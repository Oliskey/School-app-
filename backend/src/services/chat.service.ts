import prisma, { getRawPrisma } from '../config/database';
import { SocketService } from './socket.service';

// Display fields only — never credentials, never anything branch-sensitive.
const CHAT_USER_SELECT = {
    id: true, full_name: true, avatar_url: true, role: true,
    student_profile: { select: { display_name: true } }
} as const;

export class ChatService {
    /**
     * Resolves the display identity of everyone the caller shares a room with.
     *
     * Why this cannot be a nested `include`: chat rows and the users they point
     * at are scoped differently by RLS. A ChatParticipant/ChatMessage written
     * with branch_id NULL reads as school-wide and is always visible, while the
     * User it references is confined to `app.current_branch_ids`. For a teacher
     * (who has a non-empty branch list, unlike an admin or parent) the row was
     * therefore visible while its REQUIRED `user` relation resolved to null, and
     * Prisma aborted the whole query with "Inconsistent query result: Field user
     * is required to return data" — a 500 on GET /api/chat/rooms.
     *
     * Chat is inherently cross-branch: a parent in one branch talks to a teacher
     * in another. So the fix is not to hide the counterpart (that breaks the
     * feature) but to look them up with an explicit school scope instead of the
     * branch scope. School isolation — the absolute rule — is still enforced
     * here by the school_id filter; only the intra-school branch narrowing is
     * lifted, and only for these display fields.
     *
     * Without a known school we stay on the RLS-scoped client and simply return
     * whoever is visible; callers render null rather than failing.
     */
    private async loadChatUserDirectory(userIds: string[], schoolId?: string) {
        const directory = new Map<string, any>();
        const ids = [...new Set(userIds)].filter(Boolean);
        if (!ids.length) return directory;

        const users = schoolId
            ? await getRawPrisma().user.findMany({
                where: { id: { in: ids }, school_id: schoolId },
                select: CHAT_USER_SELECT,
            })
            : await prisma.user.findMany({ where: { id: { in: ids } }, select: CHAT_USER_SELECT });

        users.forEach((u: any) => directory.set(u.id, u));
        return directory;
    }

    async getChatRooms(userId: string, schoolId?: string) {
        const rooms = await prisma.chatRoom.findMany({
            where: {
                participants: { some: { user_id: userId } }
            },
            include: {
                participants: true,
                messages: {
                    take: 1,
                    orderBy: { created_at: 'desc' },
                }
            },
            orderBy: { last_message_at: 'desc' }
        });

        const directory = await this.loadChatUserDirectory(
            rooms.flatMap(room => [
                ...room.participants.map(p => p.user_id),
                ...room.messages.map(m => m.sender_id),
            ]),
            schoolId,
        );

        // Attach unread count per room
        return Promise.all(rooms.map(async (room) => {
            const participant = room.participants.find(p => p.user_id === userId);
            const lastReadAt = participant?.last_read_at;

            const unreadCount = await prisma.chatMessage.count({
                where: {
                    room_id: room.id,
                    sender_id: { not: userId },
                    is_deleted: false,
                    ...(lastReadAt ? { created_at: { gt: lastReadAt } } : {})
                }
            });

            return {
                ...room,
                participants: room.participants.map(p => ({ ...p, user: directory.get(p.user_id) ?? null })),
                messages: room.messages.map(m => ({ ...m, sender: directory.get(m.sender_id) ?? null })),
                unread_count: unreadCount,
            };
        }));
    }

    async getChatMessages(roomId: string, schoolId?: string, before?: Date) {
        // Fetch only the newest page. Older history is loaded on demand by the
        // client, so large conversations do not delay opening the chat.
        const messages = await prisma.chatMessage.findMany({
            where: {
                room_id: roomId,
                is_deleted: false,
                ...(before ? { created_at: { lt: before } } : {})
            },
            orderBy: { created_at: 'desc' },
            take: 50
        });
        // Same required-relation hazard as getChatRooms — see loadChatUserDirectory.
        const directory = await this.loadChatUserDirectory(messages.map(m => m.sender_id), schoolId);
        return messages.reverse().map(m => ({ ...m, sender: directory.get(m.sender_id) ?? null }));
    }

    async sendMessage(roomId: string, senderId: string, content: string, type: string = 'text', mediaUrl?: string) {
        // Fetch school_id from the room so we can satisfy the required FK
        const room = await prisma.chatRoom.findUnique({ where: { id: roomId }, select: { school_id: true, branch_id: true } });
        if (!room) throw new Error('Chat room not found');

        const created = await prisma.chatMessage.create({
            data: {
                room_id: roomId,
                sender_id: senderId,
                school_id: room.school_id,
                // Mirror the room's branch so a message is exactly as visible as
                // the room carrying it. Left unset, every message was written
                // branch_id NULL — school-wide — regardless of the room's scope.
                branch_id: room.branch_id,
                content,
                type,
                is_deleted: false,
                is_edited: false
            }
        });

        // Hydrated separately, not via include — see loadChatUserDirectory.
        const directory = await this.loadChatUserDirectory([senderId], room.school_id);
        const message: any = { ...created, sender: directory.get(senderId) ?? null };

        // media_url is a new column — set it via raw SQL so the running
        // Prisma client (which predates the column) doesn't reject it
        if (mediaUrl) {
            await prisma.$executeRaw`UPDATE "ChatMessage" SET media_url = ${mediaUrl} WHERE id = ${message.id}`;
            (message as any).media_url = mediaUrl;
        }

        await prisma.chatRoom.update({
            where: { id: roomId },
            data: { last_message_at: new Date() }
        });

        const roomWithParticipants = await prisma.chatRoom.findUnique({
            where: { id: roomId },
            include: { participants: true }
        });

        if (roomWithParticipants) {
            // Emit to the specific chat socket room (users who joined via 'join-chat-room')
            SocketService.emitToRoom(roomId, 'chat:message', {
                ...message,
                room_id: roomId
            });

            // Notify each participant's personal channel for sidebar updates
            roomWithParticipants.participants.forEach(participant => {
                if (participant.user_id !== senderId) {
                    SocketService.emitToUser(participant.user_id, 'user:chat_update', {
                        roomId,
                        lastMessage: message
                    });
                }
            });
        }

        return message;
    }

    async editMessage(roomId: string, messageId: string, senderId: string, content: string) {
        const message = await prisma.chatMessage.findFirst({ where: { id: messageId, room_id: roomId, sender_id: senderId, is_deleted: false } });
        if (!message) throw new Error('Message not found or you cannot edit it');
        if (message.created_at.getTime() < Date.now() - 15 * 60 * 1000) throw new Error('Messages can only be edited within 15 minutes');
        const updated = await prisma.chatMessage.update({ where: { id: messageId }, data: { content: content.trim(), is_edited: true } });
        SocketService.emitToRoom(roomId, 'chat:message_updated', updated);
        return updated;
    }

    async deleteMessageForEveryone(roomId: string, messageId: string, senderId: string) {
        const message = await prisma.chatMessage.findFirst({ where: { id: messageId, room_id: roomId, sender_id: senderId, is_deleted: false } });
        if (!message) throw new Error('Message not found or you cannot delete it');
        const updated = await prisma.chatMessage.update({ where: { id: messageId }, data: { is_deleted: true, content: 'This message was deleted' } });
        SocketService.emitToRoom(roomId, 'chat:message_deleted', { id: messageId, room_id: roomId });
        return updated;
    }

    async toggleMessageReaction(roomId: string, messageId: string, userId: string, emoji: string) {
        const allowed = ['👍', '❤️', '😂', '😮', '😢', '🙏', '👏', '🎉'];
        if (!allowed.includes(emoji)) throw new Error('This reaction is not supported');

        const updated = await prisma.$transaction(async (tx) => {
            const rows = await tx.$queryRaw<Array<{ reactions: unknown }>>`
                SELECT reactions FROM "ChatMessage"
                WHERE id = ${messageId} AND room_id = ${roomId} AND is_deleted = false
                FOR UPDATE
            `;
            if (!rows.length) throw new Error('Message not found');
            const raw = rows[0].reactions;
            const current = Array.isArray(raw) ? raw as Array<{ userId: string; emoji: string }> : [];
            const alreadyReacted = current.some(item => item.userId === userId && item.emoji === emoji);
            const next = alreadyReacted
                ? current.filter(item => !(item.userId === userId && item.emoji === emoji))
                : [...current.filter(item => !(item.userId === userId && item.emoji === emoji)), { userId, emoji }];
            await tx.$executeRaw`
                UPDATE "ChatMessage" SET reactions = ${JSON.stringify(next)}::jsonb
                WHERE id = ${messageId} AND room_id = ${roomId}
            `;
            return next;
        });
        SocketService.emitToRoom(roomId, 'chat:message_reactions_updated', { id: messageId, room_id: roomId, reactions: updated });
        return { messageId, reactions: updated };
    }

    async setMessagePinned(roomId: string, messageId: string, userId: string, pinned: boolean) {
        const message = await prisma.chatMessage.findFirst({
            where: { id: messageId, room_id: roomId, is_deleted: false },
            select: { id: true }
        });
        if (!message) throw new Error('Message not found');
        const updated = await prisma.chatMessage.update({
            where: { id: messageId },
            data: {
                is_pinned: pinned,
                pinned_by: pinned ? userId : null,
                pinned_at: pinned ? new Date() : null
            }
        });
        const payload = { id: messageId, room_id: roomId, is_pinned: updated.is_pinned, pinned_by: updated.pinned_by, pinned_at: updated.pinned_at };
        SocketService.emitToRoom(roomId, 'chat:message_pin_updated', payload);
        return payload;
    }

    async updateChatRoomPreferences(roomId: string, userId: string, input: { pinned?: boolean; archived?: boolean; mutedUntil?: Date | null }) {
        const participant = await prisma.chatParticipant.findUnique({
            where: { room_id_user_id: { room_id: roomId, user_id: userId } }
        });
        if (!participant) throw new Error('Conversation not found');
        const data: any = {};
        if (typeof input.pinned === 'boolean') data.is_pinned = input.pinned;
        if (typeof input.archived === 'boolean') data.archived_at = input.archived ? new Date() : null;
        if (input.mutedUntil !== undefined) data.muted_until = input.mutedUntil;
        const updated = await prisma.chatParticipant.update({
            where: { room_id_user_id: { room_id: roomId, user_id: userId } },
            data
        });
        return {
            roomId,
            is_pinned: updated.is_pinned,
            archived_at: updated.archived_at,
            muted_until: updated.muted_until
        };
    }

    async markRoomAsUnread(roomId: string, userId: string) {
        await prisma.chatParticipant.updateMany({
            where: { room_id: roomId, user_id: userId },
            data: { last_read_at: null }
        });
    }

    async markRoomAsRead(roomId: string, userId: string) {
        const readAt = new Date();
        await prisma.$transaction([
            prisma.chatParticipant.updateMany({
                where: { room_id: roomId, user_id: userId },
                data: { last_read_at: readAt }
            }),
            prisma.chatMessage.updateMany({
                where: { room_id: roomId, sender_id: { not: userId }, is_read: false },
                data: { is_read: true }
            })
        ]);
        SocketService.emitToRoom(roomId, 'chat:messages_read', { room_id: roomId, reader_id: userId, read_at: readAt.toISOString() });
    }

    async getUnreadCount(userId: string): Promise<number> {
        const participations = await prisma.chatParticipant.findMany({
            where: { user_id: userId }
        });
        if (participations.length === 0) return 0;

        return prisma.chatMessage.count({
            where: {
                sender_id: { not: userId },
                is_deleted: false,
                OR: participations.map(p => ({
                    room_id: p.room_id,
                    ...(p.last_read_at ? { created_at: { gt: p.last_read_at } } : {})
                }))
            }
        });
    }

    async getRoleBasedContacts(userId: string, role: string, schoolId: string, branchId?: string) {
        if (!schoolId) return { contacts: [] };

        const userSelect = {
            id: true,
            full_name: true,
            avatar_url: true,
            role: true,
            student_profile: { select: { display_name: true, grade: true, section: true } }
        };

        switch (role.toLowerCase()) {
            case 'student': {
                // All students in same branch
                const allStudents = await prisma.student.findMany({
                    where: {
                        school_id: schoolId,
                        ...(branchId ? { branch_id: branchId } : {}),
                        user_id: { not: userId }
                    },
                    include: { user: { select: userSelect } },
                    take: 400
                });

                // Teachers in same school/branch
                const teachers = await prisma.teacher.findMany({
                    where: {
                        school_id: schoolId,
                        ...(branchId ? { branch_id: branchId } : {})
                    },
                    include: { user: { select: userSelect } },
                    take: 100
                });

                // Admins
                const admins = await prisma.user.findMany({
                    where: {
                        school_id: schoolId,
                        role: { in: ['ADMIN', 'PROPRIETOR'] as any }
                    },
                    select: userSelect,
                    take: 20
                });

                // Only THIS student's own parent
                const parentLinks = await prisma.parentChild.findMany({
                    where: { student: { user_id: userId } },
                    include: {
                        parent: { include: { user: { select: userSelect } } }
                    }
                });

                return {
                    students: allStudents.map(s => this.formatContact(s.user, 'Student')).filter(Boolean),
                    teachers: teachers.map(t => this.formatContact(t.user, 'Teacher')).filter(Boolean),
                    admins: admins.map(a => this.formatContact(a, 'Admin')).filter(Boolean),
                    parents: parentLinks.map(l => this.formatContact(l.parent?.user, 'Parent')).filter(Boolean)
                };
            }

            case 'parent': {
                // Find this parent record
                const parentRecord = await prisma.parent.findFirst({ where: { user_id: userId } });

                // 1. Children only
                const childLinks = await prisma.parentChild.findMany({
                    where: { parent: { user_id: userId } },
                    include: { student: { include: { user: { select: userSelect } } } }
                });

                // 2. Admins in the same school
                const admins = await prisma.user.findMany({
                    where: {
                        school_id: schoolId,
                        role: { in: ['ADMIN', 'PROPRIETOR'] as any }
                    },
                    select: userSelect,
                    take: 20
                });

                // 3. Teachers with a valid (non-expired, active) admin-granted permission
                let teachers: any[] = [];
                if (parentRecord) {
                    const now = new Date();
                    const grants = await (prisma as any).parentTeacherChatPermission.findMany({
                        where: {
                            parent_id: parentRecord.id,
                            school_id: schoolId,
                            is_active: true,
                            OR: [
                                { expires_at: null },
                                { expires_at: { gt: now } }
                            ]
                        },
                        include: { teacher: { include: { user: { select: userSelect } } } }
                    });
                    teachers = grants.map((g: any) => this.formatContact(g.teacher?.user, 'Teacher')).filter(Boolean);
                }

                return {
                    children: childLinks.map(l => this.formatContact(l.student.user, 'Children')).filter(Boolean),
                    admins: admins.map(a => this.formatContact(a, 'Admin')).filter(Boolean),
                    ...(teachers.length > 0 ? { teachers } : {})
                };
            }

            case 'teacher': {
                // Teacher can message: admins, students (same branch), other teachers (same branch)
                const admins = await prisma.user.findMany({
                    where: {
                        school_id: schoolId,
                        role: { in: ['ADMIN', 'PROPRIETOR'] as any }
                    },
                    select: userSelect,
                    take: 20
                });

                const students = await prisma.student.findMany({
                    where: {
                        school_id: schoolId,
                        ...(branchId ? { branch_id: branchId } : {})
                    },
                    include: { user: { select: userSelect } },
                    take: 200
                });

                const otherTeachers = await prisma.teacher.findMany({
                    where: {
                        school_id: schoolId,
                        user_id: { not: userId },
                        ...(branchId ? { branch_id: branchId } : {})
                    },
                    include: { user: { select: userSelect } },
                    take: 100
                });

                return {
                    admins: admins.map(a => this.formatContact(a, 'Admin')),
                    students: students.map(s => this.formatContact(s.user, 'Student')),
                    teachers: otherTeachers.map(t => this.formatContact(t.user, 'Teacher'))
                };
            }

            case 'admin':
            case 'proprietor':
            case 'superadmin': {
                // Admin can message everyone in the school
                const students = await prisma.student.findMany({
                    where: { school_id: schoolId },
                    include: { user: { select: userSelect } },
                    take: 500
                });

                const teachers = await prisma.teacher.findMany({
                    where: { school_id: schoolId },
                    include: { user: { select: userSelect } },
                    take: 200
                });

                const parents = await prisma.parent.findMany({
                    where: { school_id: schoolId },
                    include: { user: { select: userSelect } },
                    take: 200
                });

                const otherAdmins = await prisma.user.findMany({
                    where: {
                        school_id: schoolId,
                        role: { in: ['ADMIN', 'PROPRIETOR'] as any },
                        id: { not: userId }
                    },
                    select: userSelect,
                    take: 20
                });

                return {
                    students: students.map(s => this.formatContact(s.user, 'Student')),
                    teachers: teachers.map(t => this.formatContact(t.user, 'Teacher')),
                    parents: parents.map(p => this.formatContact(p.user, 'Parent')),
                    admins: otherAdmins.map(a => this.formatContact(a, 'Admin'))
                };
            }

            default:
                return { contacts: [] };
        }
    }

    async createGroupChat(creatorId: string, schoolId: string, name: string, memberIds: string[], branchId?: string) {
        const allMemberIds = [...new Set([creatorId, ...memberIds])];

        // Same reasoning as getOrCreateDirectChat: stamp the branch so the room
        // and its participants are confined by RLS instead of being school-wide.
        const roomBranch = branchId && branchId !== 'all' ? branchId : null;

        const room = await prisma.chatRoom.create({
            data: {
                type: 'group',
                name,
                is_group: true,
                school_id: schoolId,
                branch_id: roomBranch,
                creator_id: creatorId,
                participants: {
                    create: allMemberIds.map(uid => ({
                        user_id: uid,
                        role: uid === creatorId ? 'admin' : 'member',
                        school_id: schoolId,
                        branch_id: roomBranch
                    }))
                }
            }
        });

        // Notify all members so their sidebar updates
        allMemberIds.forEach(uid => {
            if (uid !== creatorId) {
                SocketService.emitToUser(uid, 'user:chat_update', {
                    action: 'new_room',
                    roomId: room.id,
                    roomName: name,
                    isGroup: true
                });
            }
        });

        return room;
    }

    async addGroupMembers(roomId: string, actorId: string, memberIds: string[]) {
        const room = await prisma.chatRoom.findFirst({ where: { id: roomId, is_group: true } });
        if (!room) throw new Error('Group not found');
        const actor = await prisma.chatParticipant.findUnique({ where: { room_id_user_id: { room_id: roomId, user_id: actorId } } });
        if (!actor || actor.role !== 'admin') throw new Error('Only group admins can add members');
        const ids = [...new Set(memberIds)].filter(id => id && id !== actorId);
        if (!ids.length) throw new Error('Choose at least one member');
        if (ids.length > 100) throw new Error('You can add up to 100 members at a time');
        const users = await prisma.user.findMany({ where: { id: { in: ids }, school_id: room.school_id }, select: { id: true, branch_id: true, role: true } });
        if (users.length !== ids.length) throw new Error('One or more users are not available in this school');
        const roomBranch = room.branch_id;
        if (roomBranch) {
            const blocked = users.some(user => user.branch_id && user.branch_id !== roomBranch && !['ADMIN','PROPRIETOR','SUPER_ADMIN','PARENT'].includes(String(user.role).toUpperCase()));
            if (blocked) throw new Error('You can only add members from this group’s branch');
        }
        await prisma.chatParticipant.createMany({
            data: ids.map(user_id => ({ room_id: roomId, user_id, role: 'member', school_id: room.school_id, branch_id: room.branch_id })),
            skipDuplicates: true
        });
        ids.forEach(userId => SocketService.emitToUser(userId, 'user:chat_update', { action: 'new_room', roomId, roomName: room.name, isGroup: true }));
        const participants = await prisma.chatParticipant.findMany({ where: { room_id: roomId } });
        const directory = await this.loadChatUserDirectory(participants.map(p => p.user_id), room.school_id);
        return participants.map(participant => ({ ...participant, user: directory.get(participant.user_id) ?? null }));
    }

    async removeGroupMember(roomId: string, actorId: string, memberId: string) {
        const room = await prisma.chatRoom.findFirst({ where: { id: roomId, is_group: true } });
        if (!room) throw new Error('Group not found');
        const actor = await prisma.chatParticipant.findUnique({ where: { room_id_user_id: { room_id: roomId, user_id: actorId } } });
        if (!actor || actor.role !== 'admin') throw new Error('Only group admins can remove members');
        if (memberId === room.creator_id) throw new Error('The group creator cannot be removed');
        const result = await prisma.chatParticipant.deleteMany({ where: { room_id: roomId, user_id: memberId } });
        if (!result.count) throw new Error('Member not found in this group');
        SocketService.emitToUser(memberId, 'user:chat_update', { action: 'room_removed', roomId });
        return { success: true };
    }

    private formatContact(user: any, roleLabel: string) {
        if (!user) return null;
        const displayName = user.student_profile?.display_name || user.full_name || 'Unknown';
        return {
            userId: user.id,
            name: displayName,
            fullName: user.full_name,
            avatarUrl: user.avatar_url,
            role: roleLabel,
            grade: user.student_profile?.grade,
            section: user.student_profile?.section
        };
    }

    // Legacy method kept for backward compatibility
    async getChatContacts(schoolId: string, studentId: string) {
        if (!schoolId) return { teachers: [], classmates: [] };

        const teachers = await prisma.teacher.findMany({
            where: { school_id: schoolId },
            select: { id: true, full_name: true, avatar_url: true }
        });

        const student = studentId
            ? await prisma.student.findFirst({
                where: { school_id: schoolId, id: studentId },
                select: { grade: true, section: true }
            })
            : null;

        let classmates: any[] = [];
        if (student) {
            classmates = await prisma.student.findMany({
                where: {
                    school_id: schoolId,
                    grade: student.grade,
                    id: { not: studentId }
                },
                select: { id: true, full_name: true, avatar_url: true, grade: true, section: true }
            });
        }

        return { teachers, classmates };
    }

    async getOrCreateDirectChat(userId: string, targetUserId: string, schoolId: string, branchId?: string) {
        const existingRoom = await prisma.chatRoom.findFirst({
            where: {
                type: 'direct',
                AND: [
                    { participants: { some: { user_id: userId } } },
                    { participants: { some: { user_id: targetUserId } } }
                ]
            }
        });

        if (existingRoom) return existingRoom;

        // Stamp the branch so RLS can confine the room too. These rows used to be
        // written with branch_id NULL, which the policies read as "school-wide" —
        // so a cross-branch room was visible to every branch by design.
        const roomBranch = branchId && branchId !== 'all' ? branchId : null;

        const newRoom = await prisma.chatRoom.create({
            data: {
                type: 'direct',
                is_group: false,
                school_id: schoolId,
                branch_id: roomBranch,
                creator_id: userId,
                participants: {
                    create: [
                        { user_id: userId, role: 'member', school_id: schoolId, branch_id: roomBranch },
                        { user_id: targetUserId, role: 'member', school_id: schoolId, branch_id: roomBranch }
                    ]
                }
            }
        });

        SocketService.emitToUser(targetUserId, 'user:chat_update', {
            action: 'new_room',
            roomId: newRoom.id
        });

        return newRoom;
    }
}
