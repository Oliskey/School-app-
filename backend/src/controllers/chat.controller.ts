import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { ChatService } from '../services/chat.service';
import { DEMO_SCHOOL_ID } from '../config/env';
import prisma from '../config/database';
import { sendError } from '../utils/httpError';
import { getEffectiveBranchId } from '../utils/branchScope';

const chatService = new ChatService();

const resolveSchoolId = (req: AuthRequest): string | undefined =>
    req.user?.school_id || (req.user?.is_demo ? DEMO_SCHOOL_ID : undefined);

// A user may only read/post/mark-read in a room they're actually a participant
// of — without this, any authenticated user could access any room in any
// school just by knowing/guessing its id.
async function isRoomParticipant(roomId: string, userId: string): Promise<boolean> {
    const participant = await prisma.chatParticipant.findUnique({
        where: { room_id_user_id: { room_id: roomId, user_id: userId } },
        select: { id: true },
    });
    return !!participant;
}

export const getChatRooms = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.id;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        const rooms = await chatService.getChatRooms(userId, resolveSchoolId(req));
        res.json(rooms);
    } catch (error: any) {
        sendError(res, error, 'chat.controller.ts');
    }
};

export const getChatMessages = async (req: AuthRequest, res: Response) => {
    try {
        const { roomId } = req.params;
        const userId = req.user?.id;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        if (!(await isRoomParticipant(roomId as string, userId))) {
            return res.status(403).json({ message: 'You are not a participant in this conversation' });
        }
        const before = typeof req.query.before === 'string' ? new Date(req.query.before) : undefined;
        if (before && Number.isNaN(before.getTime())) {
            return res.status(400).json({ message: 'Invalid message cursor' });
        }
        const messages = await chatService.getChatMessages(roomId as string, resolveSchoolId(req), before);
        res.json(messages);
    } catch (error: any) {
        sendError(res, error, 'chat.controller.ts');
    }
};

export const sendMessage = async (req: AuthRequest, res: Response) => {
    try {
        const { roomId } = req.params;
        const { content, type, mediaUrl } = req.body;
        const senderId = req.user?.id;
        if (!senderId) return res.status(401).json({ message: 'Unauthorized' });
        if (!(await isRoomParticipant(roomId as string, senderId))) {
            return res.status(403).json({ message: 'You are not a participant in this conversation' });
        }
        const message = await chatService.sendMessage(roomId as string, senderId, content, type, mediaUrl);
        res.json(message);
    } catch (error: any) {
        sendError(res, error, 'chat.controller.ts');
    }
};

export const markRoomAsRead = async (req: AuthRequest, res: Response) => {
    try {
        const { roomId } = req.params;
        const userId = req.user?.id;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        if (!(await isRoomParticipant(roomId as string, userId))) {
            return res.status(403).json({ message: 'You are not a participant in this conversation' });
        }
        await chatService.markRoomAsRead(roomId as string, userId);
        res.json({ success: true });
    } catch (error: any) {
        sendError(res, error, 'chat.controller.ts');
    }
};

export const updateChatRoomPreferences = async (req: AuthRequest, res: Response) => {
    try {
        const roomId = String(req.params.roomId || '');
        const userId = req.user?.id;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        if (!(await isRoomParticipant(roomId, userId))) {
            return res.status(403).json({ message: 'You are not a participant in this conversation' });
        }
        const body = req.body || {};
        const input: { pinned?: boolean; archived?: boolean; mutedUntil?: Date | null } = {};
        if (typeof body.pinned === 'boolean') input.pinned = body.pinned;
        if (typeof body.archived === 'boolean') input.archived = body.archived;
        if (body.mutedUntil === null) input.mutedUntil = null;
        else if (typeof body.mutedUntil === 'string') {
            const date = new Date(body.mutedUntil);
            if (Number.isNaN(date.getTime())) return res.status(400).json({ message: 'Invalid mute expiry time' });
            input.mutedUntil = date;
        }
        if (!Object.keys(input).length) return res.status(400).json({ message: 'No valid chat preference was provided' });
        const result = await chatService.updateChatRoomPreferences(roomId, userId, input);
        res.json(result);
    } catch (error: any) {
        sendError(res, error, 'chat.controller.ts');
    }
};

export const markRoomAsUnread = async (req: AuthRequest, res: Response) => {
    try {
        const roomId = String(req.params.roomId || '');
        const userId = req.user?.id;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        if (!(await isRoomParticipant(roomId, userId))) {
            return res.status(403).json({ message: 'You are not a participant in this conversation' });
        }
        await chatService.markRoomAsUnread(roomId, userId);
        res.json({ success: true });
    } catch (error: any) {
        sendError(res, error, 'chat.controller.ts');
    }
};

export const getUnreadCount = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.id;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        const count = await chatService.getUnreadCount(userId);
        res.json({ count });
    } catch (error: any) {
        sendError(res, error, 'chat.controller.ts');
    }
};

export const getChatContacts = async (req: AuthRequest, res: Response) => {
    try {
        // schoolId must never come from the client — it's the authenticated
        // user's own tenant, full stop. A query override here would let anyone
        // pull another school's contact list just by changing the parameter.
        const schoolId = resolveSchoolId(req);
        // Only an admin may look up a DIFFERENT person's contacts (e.g. helping
        // a student troubleshoot messaging); everyone else always gets their own.
        const role = (req.user?.role || '').toLowerCase();
        const isAdmin = ['admin', 'superadmin', 'proprietor'].includes(role);
        const studentId = (isAdmin && req.query.studentId as string) || req.user?.id;
        const contacts = await chatService.getChatContacts(schoolId as string, studentId as string);
        res.json(contacts);
    } catch (error: any) {
        sendError(res, error, 'chat.controller.ts');
    }
};

export const getRoleContacts = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.id;
        const role = req.user?.role || req.user?.app_metadata?.role || 'student';
        const schoolId = resolveSchoolId(req);
        const branchId = req.user?.active_branch_id || req.user?.branch_id || (req.query.branchId as string);

        if (!userId || !schoolId) return res.status(401).json({ message: 'Unauthorized' });

        const contacts = await chatService.getRoleBasedContacts(userId, role, schoolId, branchId);
        res.json(contacts);
    } catch (error: any) {
        sendError(res, error, 'chat.controller.ts');
    }
};


// Chat crosses the branch boundary unless the participants are checked.
// A Branch MAIN teacher could open a direct room with a Branch BR2 student and
// exchange messages both ways (verified live) — the room and its participants
// were written with branch_id NULL, which RLS treats as school-wide, so the
// database could not catch it either. The owner's rule is that information
// stays inside its branch.
//
// Carve-outs match the rest of the system: a school-level/main-branch admin and
// a PARENT are branch-unrestricted (a parent's children may sit in different
// branches), and a user with no branch is school-wide.
async function assertSameBranch(req: AuthRequest, targetUserIds: string[]): Promise<{ ok: boolean; message?: string }> {
    const roleUpper = (req.user?.role || '').toUpperCase();
    const unrestricted =
        req.user?.is_main_admin === true ||
        ['ADMIN', 'PROPRIETOR', 'SUPER_ADMIN', 'PARENT'].includes(roleUpper);
    if (unrestricted) return { ok: true };

    const myBranch = req.user?.branch_id;
    if (!myBranch) return { ok: true }; // school-wide user, nothing to confine to

    const allowed = new Set<string>([myBranch, ...((req.user?.allowed_branch_ids as string[]) || [])]);

    const targets = await prisma.user.findMany({
        where: { id: { in: targetUserIds }, school_id: req.user?.school_id },
        select: { id: true, branch_id: true, role: true },
    });

    if (targets.length !== targetUserIds.length) {
        // Deliberately vague: RLS already hides users outside the caller's
        // entitlement, so a missing row here means "not visible to you" —
        // naming the branch would leak the school's structure.
        return { ok: false, message: 'One or more participants are not available to you' };
    }

    for (const t of targets) {
        // A parent or an admin on the other end is reachable from any branch —
        // the same carve-out, applied to the target rather than the caller.
        const tRole = (t.role || '').toUpperCase();
        if (['ADMIN', 'PROPRIETOR', 'SUPER_ADMIN', 'PARENT'].includes(tRole)) continue;
        // branch_id NULL = school-wide participant.
        if (t.branch_id && !allowed.has(t.branch_id)) {
            return { ok: false, message: 'You can only start a conversation within your own branch' };
        }
    }
    return { ok: true };
}

export const getOrCreateDirectChat = async (req: AuthRequest, res: Response) => {
    try {
        const { targetUserId } = req.body;
        const userId = req.user?.id;
        const schoolId = resolveSchoolId(req);
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        if (!targetUserId) return res.status(400).json({ message: 'targetUserId is required' });

        const branchCheck = await assertSameBranch(req, [targetUserId]);
        if (!branchCheck.ok) return res.status(403).json({ message: branchCheck.message });

        const room = await chatService.getOrCreateDirectChat(userId, targetUserId, schoolId || '', getEffectiveBranchId(req.user));
        res.json(room);
    } catch (error: any) {
        if (error?.code === 'P2003' || error?.code === 'P2025') {
            return res.status(404).json({ message: 'This contact is not available for chat yet.' });
        }
        res.status(400).json({ message: error.message || 'Could not start chat' });
    }
};

export const createGroupChat = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.id;
        const schoolId = resolveSchoolId(req);
        const { name, memberIds } = req.body;

        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        if (!schoolId) return res.status(401).json({ message: 'School not found' });
        if (!name?.trim()) return res.status(400).json({ message: 'Group name is required' });
        if (!Array.isArray(memberIds) || memberIds.length === 0)
            return res.status(400).json({ message: 'At least one member is required' });
        if (memberIds.length > 400)
            return res.status(400).json({ message: 'Maximum 400 members allowed' });

        const groupBranchCheck = await assertSameBranch(req, memberIds);
        if (!groupBranchCheck.ok) return res.status(403).json({ message: groupBranchCheck.message });

        const room = await chatService.createGroupChat(userId, schoolId, name.trim(), memberIds, getEffectiveBranchId(req.user));
        res.json(room);
    } catch (error: any) {
        sendError(res, error, 'chat.controller.ts');
    }
};
 
export const addGroupMembers = async (req: AuthRequest, res: Response) => {
    try {
        const actorId = req.user?.id;
        const roomId = String(req.params.roomId || '');
        const { memberIds } = req.body;
        if (!actorId) return res.status(401).json({ message: 'Unauthorized' });
        if (!Array.isArray(memberIds) || !memberIds.length) return res.status(400).json({ message: 'memberIds is required' });
        const branchCheck = await assertSameBranch(req, memberIds);
        if (!branchCheck.ok) return res.status(403).json({ message: branchCheck.message });
        const members = await chatService.addGroupMembers(roomId, actorId, memberIds);
        res.json({ success: true, members });
    } catch (error: any) {
        const status = /Only group admins/.test(error?.message) ? 403 : /not available|branch/.test(error?.message) ? 403 : /not found/.test(error?.message) ? 404 : 400;
        res.status(status).json({ message: error?.message || 'Could not add group members' });
    }
};

export const removeGroupMember = async (req: AuthRequest, res: Response) => {
    try {
        const actorId = req.user?.id;
        const roomId = String(req.params.roomId || '');
        const memberId = String(req.params.memberId || '');
        if (!actorId) return res.status(401).json({ message: 'Unauthorized' });
        const result = await chatService.removeGroupMember(roomId, actorId, memberId);
        res.json(result);
    } catch (error: any) {
        const status = /Only group admins/.test(error?.message) ? 403 : /not found/.test(error?.message) ? 404 : 400;
        res.status(status).json({ message: error?.message || 'Could not remove group member' });
    }
};

 
export const toggleChatMessageReaction = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.id;
        const roomId = String(req.params.roomId || '');
        const messageId = String(req.params.messageId || '');
        const emoji = typeof req.body?.emoji === 'string' ? req.body.emoji : '';
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        if (!(await isRoomParticipant(roomId, userId))) return res.status(403).json({ message: 'You are not a participant in this conversation' });
        const result = await chatService.toggleMessageReaction(roomId, messageId, userId, emoji);
        res.json(result);
    } catch (error: any) {
        res.status(/not found/.test(error?.message || '') ? 404 : 400).json({ message: error?.message || 'Could not update reaction' });
    }
};

export const setChatMessagePinned = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.id;
        const roomId = String(req.params.roomId || '');
        const messageId = String(req.params.messageId || '');
        const pinned = req.body?.pinned === true;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        if (!(await isRoomParticipant(roomId, userId))) return res.status(403).json({ message: 'You are not a participant in this conversation' });
        const result = await chatService.setMessagePinned(roomId, messageId, userId, pinned);
        res.json(result);
    } catch (error: any) {
        res.status(/not found/.test(error?.message || '') ? 404 : 400).json({ message: error?.message || 'Could not update pinned message' });
    }
};

export const editChatMessage = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.id;
        const roomId = String(req.params.roomId || '');
        const messageId = String(req.params.messageId || '');
        const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        if (!(await isRoomParticipant(roomId, userId)) || !content) return res.status(400).json({ message: 'A valid message and room membership are required' });
        if (content.length > 10000) return res.status(400).json({ message: 'Message is too long' });
        const message = await chatService.editMessage(roomId, messageId, userId, content);
        res.json(message);
    } catch (error: any) {
        res.status(/cannot edit|not found/.test(error?.message || '') ? 403 : 400).json({ message: error?.message || 'Could not edit message' });
    }
};

export const deleteChatMessageForEveryone = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.id;
        const roomId = String(req.params.roomId || '');
        const messageId = String(req.params.messageId || '');
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        if (!(await isRoomParticipant(roomId, userId))) return res.status(403).json({ message: 'You are not a participant in this conversation' });
        const result = await chatService.deleteMessageForEveryone(roomId, messageId, userId);
        res.json({ success: true, message: result });
    } catch (error: any) {
        res.status(403).json({ message: error?.message || 'Could not delete message' });
    }
};
