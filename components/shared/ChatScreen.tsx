import React, { useState, useRef, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'react-hot-toast';
import { api } from '../../lib/api';
import {
    SendIcon,
    PaperclipIcon,
    HappyIcon,
    ChevronLeftIcon
} from '../../constants';
import { formatDistanceToNow } from 'date-fns';
import { useAuth } from '../../context/AuthContext';
import { useProfile } from '../../context/ProfileContext';
import { useSocket } from '../../context/SocketContext';

// ─── Keyframes injected once into the document ───────────────────────────────
const CHAT_STYLES = `
  @keyframes typing-wave {
    0%, 60%, 100% { transform: translateY(0); opacity: 0.45; }
    30% { transform: translateY(-5px); opacity: 1; }
  }
  @keyframes msg-in {
    from { opacity: 0; transform: translateY(6px) scale(0.97); }
    to   { opacity: 1; transform: translateY(0)   scale(1);    }
  }
  .chat-bubble-in  { animation: msg-in 0.18s ease-out forwards; }
  .chat-typing-dot { animation: typing-wave 1.3s ease-in-out infinite; }
  .chat-typing-dot:nth-child(2) { animation-delay: 0.15s; }
  .chat-typing-dot:nth-child(3) { animation-delay: 0.30s; }
`;

// ─── Helpers ─────────────────────────────────────────────────────────────────
const isSameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth()    === b.getMonth()    &&
    a.getDate()     === b.getDate();

const formatDateLabel = (date: Date): string => {
    const now   = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yest  = new Date(today.getTime() - 86_400_000);
    const week  = new Date(today.getTime() - 6 * 86_400_000);
    if (date >= today) return 'Today';
    if (date >= yest)  return 'Yesterday';
    if (date >= week)  return date.toLocaleDateString('en-US', { weekday: 'long' });
    return date.toLocaleDateString('en-US', {
        month: 'short', day: 'numeric',
        ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' })
    });
};

const GROUP_MS = 2 * 60 * 1000; // consecutive messages within 2 min collapse avatar/name

const isFirstInGroup = (msgs: any[], i: number) => {
    if (i === 0) return true;
    const p = msgs[i - 1], c = msgs[i];
    return p.senderId !== c.senderId ||
        new Date(c.createdAt).getTime() - new Date(p.createdAt).getTime() > GROUP_MS;
};

const isLastInGroup = (msgs: any[], i: number) => {
    if (i === msgs.length - 1) return true;
    const n = msgs[i + 1], c = msgs[i];
    return n.senderId !== c.senderId ||
        new Date(n.createdAt).getTime() - new Date(c.createdAt).getTime() > GROUP_MS;
};

// ─── Skeleton screens ─────────────────────────────────────────────────────────
const MessageSkeleton: React.FC<{ themeLight: string }> = ({ themeLight }) => (
    <div className="flex flex-col gap-3 p-4 animate-pulse">
        <div className="flex items-end gap-2">
            <div className="w-7 h-7 rounded-full bg-gray-200 flex-shrink-0" />
            <div className="h-10 bg-gray-200 rounded-2xl rounded-tl-none w-48" />
        </div>
        <div className="flex justify-end">
            <div className={`h-10 ${themeLight} rounded-2xl rounded-tr-none w-36`} />
        </div>
        <div className="flex items-end gap-2">
            <div className="w-7 h-7 rounded-full bg-gray-200 flex-shrink-0" />
            <div className="h-10 bg-gray-200 rounded-2xl rounded-tl-none w-64" />
        </div>
        <div className="flex justify-end">
            <div className={`h-10 ${themeLight} rounded-2xl rounded-tr-none w-52`} />
        </div>
        <div className="flex items-end gap-2">
            <div className="w-7 h-7 rounded-full bg-transparent flex-shrink-0" />
            <div className="h-10 bg-gray-200 rounded-2xl rounded-tl-none w-40" />
        </div>
    </div>
);

const SidebarSkeleton: React.FC = () => (
    <>
        {[...Array(5)].map((_, i) => (
            <div key={i} className="flex items-center gap-3 p-4 border-b border-gray-50/80 animate-pulse">
                <div className="w-11 h-11 rounded-full bg-gray-200 flex-shrink-0" />
                <div className="flex-1 space-y-2 min-w-0">
                    <div className="flex justify-between">
                        <div className="h-3.5 bg-gray-200 rounded-full w-2/5" />
                        <div className="h-3 bg-gray-100 rounded-full w-10" />
                    </div>
                    <div className="h-3 bg-gray-100 rounded-full w-3/5" />
                </div>
            </div>
        ))}
    </>
);

// ─── Types / theme ────────────────────────────────────────────────────────────
interface ChatScreenProps {
    conversationId?: string;
    currentUserId?: string;
    themeColor?: 'indigo' | 'orange' | 'purple' | 'green' | 'blue';
    conversation?: any;
    roomDetails?: any;
    hideHeader?: boolean;
    onBack?: () => void;
    navigateTo?: (view: string, title: string, props?: any) => void;
    targetUserId?: string;
    targetUserName?: string;
    targetUserAvatar?: string | null;
    schoolId?: string;
    isGroup?: boolean;
    forceChatPanel?: boolean;
}

const THEME_STYLES = {
    indigo: { primary: 'bg-indigo-600', bubble: 'bg-indigo-600', text: 'text-indigo-600', light: 'bg-indigo-100', ring: 'ring-indigo-200' },
    orange: { primary: 'bg-orange-500', bubble: 'bg-orange-500', text: 'text-orange-600', light: 'bg-orange-100', ring: 'ring-orange-200' },
    purple: { primary: 'bg-purple-600', bubble: 'bg-purple-600', text: 'text-purple-600', light: 'bg-purple-100', ring: 'ring-purple-200' },
    green:  { primary: 'bg-green-600',  bubble: 'bg-green-600',  text: 'text-green-600',  light: 'bg-green-100',  ring: 'ring-green-200'  },
    blue:   { primary: 'bg-blue-600',   bubble: 'bg-blue-600',   text: 'text-blue-600',   light: 'bg-blue-100',   ring: 'ring-blue-200'   }
};

const COMMON_EMOJIS = ['😀','😂','🤣','😍','🥰','😎','🤓','😭','😬','🙄','👍','👎','👏','🙏','🔥','✨','❤️','💔','✅','❌'];

// ─── Component ────────────────────────────────────────────────────────────────
const ChatScreen: React.FC<ChatScreenProps> = ({
    conversationId, conversation, roomDetails, currentUserId, themeColor = 'indigo', hideHeader = false,
    onBack, navigateTo,
    targetUserId, targetUserName, targetUserAvatar, schoolId: propSchoolId, isGroup,
    forceChatPanel
}) => {
    const { user }    = useAuth();
    const { profile } = useProfile();
    const { socket }  = useSocket();
    const theme = THEME_STYLES[themeColor] || THEME_STYLES.indigo;

    // Inject keyframes once
    useEffect(() => {
        const id = 'chat-screen-styles';
        if (!document.getElementById(id)) {
            const el = document.createElement('style');
            el.id = id;
            el.textContent = CHAT_STYLES;
            document.head.appendChild(el);
        }
    }, []);

    const resolvedId = conversationId || conversation?.id || null;
    const [activeConversationId, setActiveConversationId] = useState<string | null>(resolvedId);
    const [conversations, setConversations]               = useState<any[]>([]);
    const [loadingConversations, setLoadingConversations] = useState(true);
    const [searchQuery, setSearchQuery]                   = useState('');
    const [chatFilter, setChatFilter] = useState<'all' | 'unread' | 'groups' | 'archived'>('all');
    const [chatMenuId, setChatMenuId] = useState<string | null>(null);
    const [showGroupManager, setShowGroupManager] = useState(false);
    const [groupDirectory, setGroupDirectory] = useState<any[]>([]);
    const [selectedGroupMemberIds, setSelectedGroupMemberIds] = useState<string[]>([]);
    const [loadingGroupManager, setLoadingGroupManager] = useState(false);
    const [savingGroupMembers, setSavingGroupMembers] = useState(false);

    const [messageSearchQuery, setMessageSearchQuery] = useState('');
    const [contextMessage, setContextMessage] = useState<any | null>(null);
    const [selectedMessageIds, setSelectedMessageIds] = useState<string[]>([]);
    const [messageSelectionMode, setMessageSelectionMode] = useState(false);
    const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const touchStartPositionRef = useRef<{ x: number; y: number } | null>(null);
    const [messages, setMessages]                 = useState<any[]>([]);
    const [inputText, setInputText]               = useState('');
    const [replyingTo, setReplyingTo] = useState<any | null>(null);
    const [forwardingMessage, setForwardingMessage] = useState<any | null>(null);
    const [forwardRooms, setForwardRooms] = useState<any[]>([]);
    const [loadingForwardRooms, setLoadingForwardRooms] = useState(false);
    const [infoMessage, setInfoMessage] = useState<any | null>(null);
    const [activeRoomDetails, setActiveRoomDetails] = useState<any>(roomDetails || null);
    const [loadingMessages, setLoadingMessages]   = useState(false);
    const [hasMoreMessages, setHasMoreMessages] = useState(false);
    const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);

    // Follow the parent-driven conversation. `activeConversationId` was only
    // seeded ONCE at mount from the prop, so in the two-pane MessagesLayout,
    // clicking a different conversation changed the prop but the open chat stayed
    // stuck on the first one. Sync whenever the incoming id actually changes.
    // (Guarded by `resolvedId` being truthy so ChatScreen's own standalone
    // sidebar selection — where the prop stays null — is never clobbered.)
    useEffect(() => {
        if (resolvedId && resolvedId !== activeConversationId) {
            setActiveConversationId(resolvedId);
            setMessages([]);
            if (roomDetails) setActiveRoomDetails(roomDetails);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [resolvedId]);
    const [typingUsers, setTypingUsers]           = useState<string[]>([]);
    const [recordingUserIds, setRecordingUserIds] = useState<string[]>([]);
    const [onlineUserIds, setOnlineUserIds] = useState<string[]>([]);
    useEffect(() => {
        setRecordingUserIds([]);
        if (!socket) return;
        const applyRecording = ({ roomId, userId, isRecording }: { roomId: string; userId: string; isRecording: boolean }) => {
            if (roomId !== activeConversationId || userId === effectiveUserId) return;
            setRecordingUserIds(previous => isRecording ? (previous.includes(userId) ? previous : [...previous, userId]) : previous.filter(id => id !== userId));
        };
        socket.on('user:recording', applyRecording);
        return () => socket.off('user:recording', applyRecording);
    }, [socket, activeConversationId, effectiveUserId]);

    useEffect(() => {
        if (!socket) return;
        const applySnapshot = ({ userIds }: { userIds: string[] }) => setOnlineUserIds(userIds || []);
        const applyPresence = ({ userId, isOnline }: { userId: string; isOnline: boolean }) => {
            setOnlineUserIds(previous => isOnline
                ? (previous.includes(userId) ? previous : [...previous, userId])
                : previous.filter(id => id !== userId));
        };
        socket.on('user:presence_snapshot', applySnapshot);
        socket.on('user:presence', applyPresence);
        socket.emit('get-online-users');
        return () => {
            socket.off('user:presence_snapshot', applySnapshot);
            socket.off('user:presence', applyPresence);
        };
    }, [socket]);
    const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // 1024px breakpoint — tablets stay in mobile single-column layout
    const [isMobileView, setIsMobileView] = useState(window.innerWidth < 1024);
    const messageScrollRef = useRef<HTMLDivElement>(null);

    // Keep the newest messages in view when the composer receives focus.
    // The delayed passes account for the mobile keyboard changing the viewport
    // after the initial focus event.
    const scrollToLatestMessage = useCallback((behavior: ScrollBehavior = 'smooth') => {
        const scrollToBottom = () => {
            const list = messageScrollRef.current;
            if (list) list.scrollTo({ top: list.scrollHeight, behavior });
        };
        requestAnimationFrame(() => {
            scrollToBottom();
            requestAnimationFrame(scrollToBottom);
        });
        window.setTimeout(scrollToBottom, 250);
        window.setTimeout(scrollToBottom, 450);
    }, []);
    const preserveMessageScrollRef = useRef(false);
    const outgoingMessagesRef = useRef<Map<string, any>>(new Map());
    const optimisticMessageSequenceRef = useRef(0);

    const effectiveUserId = currentUserId || user?.id;

    const [pendingTargetUserId]  = useState<string | undefined>(targetUserId);
    const [pendingTargetName]    = useState<string | undefined>(targetUserName);
    const [pendingTargetAvatar]  = useState<string | null | undefined>(targetUserAvatar);
    const resolvedSchoolId = propSchoolId ||
        (user as any)?.school_id ||
        (user as any)?.user_metadata?.school_id ||
        (user as any)?.app_metadata?.school_id || '';

    const isPendingChat = !activeConversationId && !!pendingTargetUserId;

    useEffect(() => {
        let t: ReturnType<typeof setTimeout>;
        const fn = () => { clearTimeout(t); t = setTimeout(() => setIsMobileView(window.innerWidth < 1024), 100); };
        window.addEventListener('resize', fn);
        return () => { window.removeEventListener('resize', fn); clearTimeout(t); };
    }, []);

    // Load conversation list (for standalone sidebar mode)
    useEffect(() => {
        const load = async () => {
            // The Messages page already loaded this user's rooms. Do not fetch them
            // again when ChatScreen is embedded for a selected conversation.
            if (resolvedId || forceChatPanel) {
                setLoadingConversations(false);
                return;
            }
            if (!effectiveUserId) {
                setLoadingConversations(false);
                return;
            }
            try {
                const data = await api.getChatRooms();
                if (data) {
                    const formatted = data.map((c: any) => {
                        const other = c.participants?.find((p: any) => p.user_id !== effectiveUserId)?.user;
                        const displayName = other?.student_profile?.display_name || other?.full_name || c.name || 'Chat';
                        return {
                            id: c.id,
                            name: displayName,
                            lastMessage: c.messages?.[0]?.content || 'No messages yet',
                            time: c.last_message_at ? formatDistanceToNow(new Date(c.last_message_at)) + ' ago' : '',
                            unreadCount: c.unread_count || 0,
                            isPinned: Boolean(c.participants?.find((p: any) => p.user_id === effectiveUserId)?.is_pinned),
                            archivedAt: c.participants?.find((p: any) => p.user_id === effectiveUserId)?.archived_at || null,
                            mutedUntil: c.participants?.find((p: any) => p.user_id === effectiveUserId)?.muted_until || null,
                            isGroup: Boolean(c.is_group || c.type === 'group'),
                            avatar: other?.avatar_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=random`,
                            role: other?.role
                        };
                    });
                    setConversations(formatted);
                }
            } catch (err) {
                console.error('Error fetching conversations', err);
            } finally {
                setLoadingConversations(false);
            }
        };
        load();
    }, [effectiveUserId, resolvedId, forceChatPanel]);

    // Load messages for active conversation
    const loadMessages = useCallback(async (showLoader = true) => {
        if (!activeConversationId) return;
        if (showLoader) setLoadingMessages(true);
        try {
            const data = await api.getMessages(activeConversationId);
            if (data) {
                setHasMoreMessages(data.length === 50);
                const serverMessages = data.map((m: any) => ({
                    id: m.id, content: m.content, senderId: m.sender_id,
                    createdAt: m.created_at, type: m.type, mediaUrl: m.media_url,
                    reactions: Array.isArray(m.reactions) ? m.reactions : [],
                    is_pinned: Boolean(m.is_pinned), pinned_by: m.pinned_by, pinned_at: m.pinned_at,
                    is_edited: Boolean(m.is_edited), is_deleted: Boolean(m.is_deleted),
                    is_read: Boolean(m.is_read),
                    deliveryStatus: m.is_read ? 'read' : 'sent',
                    sender: {
                        id: m.sender?.id || m.sender_id,
                        name: m.sender?.student_profile?.display_name || m.sender?.full_name || 'User',
                        avatarUrl: m.sender?.avatar_url, role: m.sender?.role
                    }
                }));
                const pendingMessages = Array.from(outgoingMessagesRef.current.values());
                const serverIds = new Set(serverMessages.map((message: any) => message.id));
                setMessages([...serverMessages, ...pendingMessages.filter(message => !serverIds.has(message.id))]);
                const room = conversations.find(c => c.id === activeConversationId);
                if (room) setActiveRoomDetails(room);
            }
        } catch (e) {
            console.error('Error fetching messages', e);
        } finally {
            if (showLoader) setLoadingMessages(false);
        }
    }, [activeConversationId, conversations]);

    const loadOlderMessages = useCallback(async () => {
        if (!activeConversationId || !hasMoreMessages || loadingOlderMessages || !messages.length) return;
        const firstMessage = messages[0];
        const messageList = messageScrollRef.current;
        const previousHeight = messageList?.scrollHeight || 0;
        const previousTop = messageList?.scrollTop || 0;
        setLoadingOlderMessages(true);
        try {
            const older = await api.getMessages(activeConversationId, firstMessage.createdAt);
            setHasMoreMessages(older.length === 50);
            if (older.length) {
                preserveMessageScrollRef.current = true;
                setMessages(current => {
                    const existing = new Set(current.map(message => message.id));
                    return [...older.filter((message: any) => !existing.has(message.id)).map((m: any) => ({
                        id: m.id,
                        content: m.content,
                        senderId: m.sender_id,
                        createdAt: m.created_at,
                        type: m.type,
                        mediaUrl: m.media_url,
                        sender: {
                            id: m.sender?.id || m.sender_id,
                            name: m.sender?.student_profile?.display_name || m.sender?.full_name || 'User',
                            avatarUrl: m.sender?.avatar_url,
                            role: m.sender?.role
                        }
                    })), ...current];
                });
                requestAnimationFrame(() => {
                    if (messageList) messageList.scrollTop = messageList.scrollHeight - previousHeight + previousTop;
                });
            }
        } catch (error) {
            console.error('Error loading older messages', error);
            toast.error('Could not load earlier messages. Please try again.');
        } finally {
            setLoadingOlderMessages(false);
        }
    }, [activeConversationId, hasMoreMessages, loadingOlderMessages, messages]);

    useEffect(() => {
        if (activeConversationId) {
            loadMessages(true);
            api.markRoomAsRead(activeConversationId).catch(() => {});
        }
    }, [activeConversationId]);

    // Socket: real-time messages + typing
    useEffect(() => {
        if (!socket || !activeConversationId) return;
        socket.emit('join-chat-room', activeConversationId);

        const handleNewMessage = (data: any) => {
            if (data.room_id !== activeConversationId) return;
            const newMsg = {
                id: data.id, content: data.content, senderId: data.sender_id,
                createdAt: data.created_at, type: data.type, mediaUrl: data.media_url,
                sender: {
                    id: data.sender?.id || data.sender_id,
                    name: data.sender?.student_profile?.display_name || data.sender?.full_name || 'User',
                    avatarUrl: data.sender?.avatar_url, role: data.sender?.role
                }
            };
            const pendingEntry = Array.from(outgoingMessagesRef.current.entries()).find(([, pending]) =>
                pending.senderId === newMsg.senderId && pending.content === newMsg.content &&
                pending.type === newMsg.type && pending.deliveryStatus === 'sending'
            );
            if (pendingEntry) {
                outgoingMessagesRef.current.delete(pendingEntry[0]);
                newMsg.deliveryStatus = 'sent';
            }
            setMessages(prev => {
                if (prev.some(message => message.id === newMsg.id)) return prev;
                if (pendingEntry) return prev.map(message => message.id === pendingEntry[0] ? newMsg : message);
                return [...prev, newMsg];
            });
            api.markRoomAsRead(activeConversationId).catch(() => {});
        };

        const handleTyping = ({ userId, isTyping }: { userId: string; isTyping: boolean }) => {
            if (userId === effectiveUserId) return;
            setTypingUsers(prev =>
                isTyping ? (prev.includes(userId) ? prev : [...prev, userId]) : prev.filter(u => u !== userId)
            );
        };

        const handleMessageUpdated = (updated: any) => {
            setMessages(prev => prev.map(message => message.id === updated.id ? {
                ...message,
                content: updated.content,
                is_edited: true,
                isEdited: true
            } : message));
        };
        const handleMessageDeleted = ({ id }: { id: string }) => {
            setMessages(prev => prev.map(message => message.id === id ? {
                ...message,
                content: 'This message was deleted',
                is_deleted: true,
                isDeleted: true
            } : message));
        };

        socket.on('chat:message', handleNewMessage);
        socket.on('chat:message_updated', handleMessageUpdated);
        const handleReactionsUpdated = ({ id, reactions }: { id: string; reactions: any[] }) => {
            setMessages(prev => prev.map(message => message.id === id ? { ...message, reactions: reactions || [] } : message));
        };
        const handlePinUpdated = (payload: any) => {
            setMessages(prev => prev.map(message => message.id === payload.id ? { ...message, is_pinned: payload.is_pinned, pinned_by: payload.pinned_by, pinned_at: payload.pinned_at } : message));
        };

        const handleMessagesRead = ({ reader_id }: { reader_id: string }) => {
            if (reader_id === effectiveUserId) return;
            setMessages(prev => prev.map(message => message.senderId === effectiveUserId ? { ...message, is_read: true, deliveryStatus: 'read' } : message));
        };

        socket.on('chat:message_deleted', handleMessageDeleted);
        socket.on('chat:messages_read', handleMessagesRead);
        socket.on('chat:message_reactions_updated', handleReactionsUpdated);
        socket.on('chat:message_pin_updated', handlePinUpdated);
        socket.on('user:typing', handleTyping);
        return () => {
            socket.emit('leave-chat-room', activeConversationId);
            socket.off('chat:message', handleNewMessage);
            socket.off('chat:message_updated', handleMessageUpdated);
            socket.off('chat:message_deleted', handleMessageDeleted);
            socket.off('chat:messages_read', handleMessagesRead);
            socket.off('chat:message_reactions_updated', handleReactionsUpdated);
            socket.off('chat:message_pin_updated', handlePinUpdated);
            socket.off('user:typing', handleTyping);
        };
    }, [socket, activeConversationId, effectiveUserId]);

    useEffect(() => {
        if (preserveMessageScrollRef.current) {
            preserveMessageScrollRef.current = false;
            return;
        }
        const messageList = messageScrollRef.current;
        if (!messageList) return;
        messageList.scrollTo({ top: messageList.scrollHeight, behavior: 'smooth' });
    }, [messages, typingUsers]);

    // File upload
    const [isUploading, setIsUploading]           = useState(false);
    const [pendingAttachments, setPendingAttachments] = useState<{ file: File; previewUrl: string; type: 'image' | 'video' | 'document' | 'audio' }[]>([]);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const pendingAttachmentsRef = useRef(pendingAttachments);
    useEffect(() => { pendingAttachmentsRef.current = pendingAttachments; }, [pendingAttachments]);
    const [showEmojiPicker, setShowEmojiPicker]   = useState(false);
    const [isRecordingVoice, setIsRecordingVoice] = useState(false);
    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const recordingStreamRef = useRef<MediaStream | null>(null);
    const recordingChunksRef = useRef<Blob[]>([]);

    // Cleanup on unmount — stop typing timer and revoke any lingering object URLs
    useEffect(() => {
        return () => {
            if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
            pendingAttachmentsRef.current.forEach(att => URL.revokeObjectURL(att.previewUrl));
            recordingStreamRef.current?.getTracks().forEach(track => track.stop());
            if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
        };
    }, []);

    // Close emoji picker on outside click
    const emojiPickerRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!showEmojiPicker) return;
        const handle = (e: MouseEvent) => {
            if (emojiPickerRef.current && !emojiPickerRef.current.contains(e.target as Node)) {
                setShowEmojiPicker(false);
            }
        };
        document.addEventListener('mousedown', handle);
        return () => document.removeEventListener('mousedown', handle);
    }, [showEmojiPicker]);

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (!e.target.files) return;
        const allowedTypes = new Set([
            'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp',
            'video/mp4', 'video/webm', 'audio/mpeg', 'audio/wav', 'audio/webm',
            'application/pdf', 'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'application/vnd.ms-powerpoint',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            'text/plain', 'text/csv'
        ]);
        (Array.from(e.target.files) as File[]).forEach(file => {
            if (file.size > 4 * 1024 * 1024) { toast.error(`"${file.name}" is too large (max 4MB)`); return; }
            if (!allowedTypes.has(file.type)) { toast.error(`"${file.name}" is not a supported file type.`); return; }
            const type = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'document';
            setPendingAttachments(prev => [...prev, { file, previewUrl: URL.createObjectURL(file), type }]);
        });
        if (fileInputRef.current) fileInputRef.current.value = '';
    };

    const startVoiceRecording = async () => {
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
            toast.error('Voice recording is not supported by this browser.');
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            recordingStreamRef.current = stream;
            recordingChunksRef.current = [];
            const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
            const recorder = new MediaRecorder(stream, { mimeType: preferredMime });
            mediaRecorderRef.current = recorder;
            recorder.ondataavailable = event => {
                if (event.data.size > 0) recordingChunksRef.current.push(event.data);
            };
            recorder.onerror = () => toast.error('Voice recording failed. Please try again.');
            recorder.onstop = () => {
                const blob = new Blob(recordingChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
                stream.getTracks().forEach(track => track.stop());
                recordingStreamRef.current = null;
                if (!blob.size) { toast.error('No audio was recorded.'); return; }
                if (blob.size > 4 * 1024 * 1024) { toast.error('Voice message is too large (max 4MB).'); return; }
                const voiceFile = new File([blob], `voice-message-${Date.now()}.webm`, { type: 'audio/webm' });
                setPendingAttachments(prev => [...prev, { file: voiceFile, previewUrl: URL.createObjectURL(blob), type: 'audio' }]);
            };
            recorder.start();
            if (activeConversationId) socket?.emit('recording', { roomId: activeConversationId, isRecording: true });
            setIsRecordingVoice(true);
        } catch (error: any) {
            toast.error(error?.name === 'NotAllowedError' ? 'Allow microphone access to record a voice message.' : 'Could not start voice recording.');
        }
    };

    const stopVoiceRecording = () => {
        if (mediaRecorderRef.current?.state === 'recording') {
            mediaRecorderRef.current.stop();
            if (activeConversationId) socket?.emit('recording', { roomId: activeConversationId, isRecording: false });
            setIsRecordingVoice(false);
        }
    };

    const openGroupManager = async () => {
        if (!activeConversationId) return;
        setLoadingGroupManager(true);
        setShowGroupManager(true);
        try {
            const [rooms, directory] = await Promise.all([
                api.getChatRooms(),
                api.get('/chat/contacts/role')
            ]);
            const room = (rooms || []).find((item: any) => item.id === activeConversationId);
            if (room) setActiveRoomDetails((prev: any) => ({ ...prev, ...room }));
            const people = Object.values((directory || {}) as Record<string, any>).flatMap((value: any) => Array.isArray(value) ? value : []);
            const existing = new Set((room?.participants || activeRoomDetails?.participants || []).map((p: any) => p.user_id || p.userId));
            setGroupDirectory(people.filter((person: any) => person?.userId && !existing.has(person.userId)));
        } catch (error: any) {
            toast.error(error?.message || 'Could not load group members.');
        } finally {
            setLoadingGroupManager(false);
        }
    };

    const addSelectedGroupMembers = async () => {
        if (!activeConversationId || !selectedGroupMemberIds.length) return;
        setSavingGroupMembers(true);
        try {
            await api.addGroupMembers(activeConversationId, selectedGroupMemberIds);
            toast.success('Members added to the group.');
            setSelectedGroupMemberIds([]);
            await openGroupManager();
        } catch (error: any) {
            toast.error(error?.message || 'Could not add members.');
        } finally {
            setSavingGroupMembers(false);
        }
    };

    const removeGroupMemberFromRoom = async (memberId: string) => {
        if (!activeConversationId || !window.confirm('Remove this member from the group?')) return;
        try {
            await api.removeGroupMember(activeConversationId, memberId);
            setActiveRoomDetails((prev: any) => ({
                ...prev,
                participants: (prev?.participants || []).filter((p: any) => (p.user_id || p.userId) !== memberId)
            }));
            toast.success('Member removed.');
        } catch (error: any) {
            toast.error(error?.message || 'Could not remove this member.');
        }
    };

    const handleTypingChange = (value: string) => {
        setInputText(value);
        if (!socket || !activeConversationId) return;
        socket.emit('typing', { roomId: activeConversationId, userId: effectiveUserId, isTyping: true });
        if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = setTimeout(() => {
            socket.emit('typing', { roomId: activeConversationId, userId: effectiveUserId, isTyping: false });
        }, 1500);
    };

    const editOwnMessage = async (message: any) => {
        if (!activeConversationId || !message?.id) return;
        const nextContent = window.prompt('Edit message', String(message.content || ''));
        if (nextContent === null || !nextContent.trim() || nextContent.trim() === String(message.content || '').trim()) return;
        try {
            const updated = await api.editChatMessage(activeConversationId, message.id, nextContent.trim());
            setMessages(prev => prev.map(item => item.id === message.id ? { ...item, content: nextContent.trim(), is_edited: true, isEdited: true } : item));
            toast.success('Message updated.');
        } catch (error: any) { toast.error(error?.message || 'Could not edit message.'); }
    };

    const deleteOwnMessage = async (message: any) => {
        if (!activeConversationId || !message?.id || !window.confirm('Delete this message for everyone?')) return;
        try {
            await api.deleteChatMessageForEveryone(activeConversationId, message.id);
            setMessages(prev => prev.map(item => item.id === message.id ? { ...item, content: 'This message was deleted', is_deleted: true, isDeleted: true } : item));
            toast.success('Message deleted.');
        } catch (error: any) { toast.error(error?.message || 'Could not delete message.'); }
    };

    const openForwardPicker = async (message: any) => {
        setContextMessage(null);
        setForwardingMessage(message);
        setLoadingForwardRooms(true);
        try {
            const rooms = await api.getChatRooms();
            setForwardRooms(Array.isArray(rooms) ? rooms : []);
        } catch (error: any) {
            setForwardingMessage(null);
            toast.error(error?.message || 'Could not load chats to forward to.');
        } finally {
            setLoadingForwardRooms(false);
        }
    };

    const forwardMessageToRoom = async (room: any) => {
        if (!forwardingMessage || !room?.id) return;
        try {
            const originalContent = String(forwardingMessage.content || forwardingMessage.mediaUrl || 'Attachment');
            await api.sendMessage({
                conversation_id: room.id,
                content: `Forwarded\\n${originalContent}`,
                type: forwardingMessage.type || 'text',
                media_url: forwardingMessage.mediaUrl
            });
            setForwardingMessage(null);
            toast.success('Message forwarded.');
        } catch (error: any) {
            toast.error(error?.message || 'Could not forward this message.');
        }
    };

    const toggleMessageReaction = async (message: any, emoji: string) => {
        if (!activeConversationId || !message?.id || String(message.id).startsWith('optimistic-')) return;
        try {
            const result = await api.toggleChatMessageReaction(activeConversationId, message.id, emoji);
            setMessages(prev => prev.map(item => item.id === message.id ? { ...item, reactions: result.reactions || [] } : item));
        } catch (error: any) {
            toast.error(error?.message || 'Could not add reaction.');
        }
    };

    const toggleMessagePin = async (message: any) => {
        if (!activeConversationId || !message?.id || String(message.id).startsWith('optimistic-')) return;
        const nextPinned = !(message.is_pinned || message.isPinned);
        try {
            const result = await api.setChatMessagePinned(activeConversationId, message.id, nextPinned);
            setMessages(prev => prev.map(item => item.id === message.id ? { ...item, is_pinned: result.is_pinned, pinned_by: result.pinned_by, pinned_at: result.pinned_at } : item));
            setContextMessage(null);
            toast.success(nextPinned ? 'Message pinned.' : 'Message unpinned.');
        } catch (error: any) {
            toast.error(error?.message || 'Could not update pinned message.');
        }
    };

    const clearLongPressTimer = () => {
        if (longPressTimerRef.current) {
            clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
    };

    const startMessageLongPress = (message: any, event: React.TouchEvent) => {
        clearLongPressTimer();
        touchStartPositionRef.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
        longPressTimerRef.current = setTimeout(() => {
            setContextMessage(message);
            longPressTimerRef.current = null;
        }, 500);
    };

    const moveMessageLongPress = (event: React.TouchEvent) => {
        const start = touchStartPositionRef.current;
        const touch = event.touches[0];
        if (!start || !touch) return;
        if (Math.abs(touch.clientX - start.x) > 12 || Math.abs(touch.clientY - start.y) > 12) {
            clearLongPressTimer();
            touchStartPositionRef.current = null;
        }
    };

    const toggleMessageSelection = (message: any) => {
        if (!message?.id) return;
        setSelectedMessageIds(previous => previous.includes(message.id)
            ? previous.filter(id => id !== message.id)
            : [...previous, message.id]);
    };

    const copySelectedMessages = async () => {
        const selected = messages.filter(message => selectedMessageIds.includes(message.id));
        const text = selected.map(message => String(message.content || message.mediaUrl || '').trim()).filter(Boolean).join('\n');
        if (!text) { toast.error('There is nothing to copy.'); return; }
        try {
            await navigator.clipboard.writeText(text);
            toast.success(`${selected.length} messages copied`);
            setSelectedMessageIds([]);
            setMessageSelectionMode(false);
        } catch { toast.error('Could not copy these messages on this device.'); }
    };

    const copyMessage = async (message: any) => {
        const value = String(message.content || message.mediaUrl || '').trim();
        if (!value) {
            toast.error('There is nothing to copy.');
            return;
        }
        try {
            await navigator.clipboard.writeText(value);
            toast.success('Message copied');
        } catch {
            toast.error('Could not copy this message on this device.');
        }
    };

    const retryFailedMessage = async (message: any) => {
        if (!activeConversationId || !effectiveUserId || message.deliveryStatus !== 'failed') return;
        const retrying = { ...message, deliveryStatus: 'sending' };
        outgoingMessagesRef.current.set(message.id, retrying);
        setMessages(prev => prev.map(item => item.id === message.id ? retrying : item));
        try {
            const saved: any = await api.sendMessage({
                conversation_id: activeConversationId,
                sender_id: effectiveUserId,
                content: message.content,
                type: message.type || 'text',
                media_url: message.mediaUrl
            });
            outgoingMessagesRef.current.delete(message.id);
            if (saved?.id) {
                const confirmed = {
                    ...retrying,
                    id: saved.id,
                    senderId: saved.sender_id || effectiveUserId,
                    createdAt: saved.created_at || retrying.createdAt,
                    deliveryStatus: 'sent'
                };
                setMessages(prev => prev.map(item => item.id === message.id ? confirmed : item));
            } else {
                setMessages(prev => prev.map(item => item.id === message.id ? { ...retrying, deliveryStatus: 'sent' } : item));
            }
        } catch (error: any) {
            outgoingMessagesRef.current.delete(message.id);
            setMessages(prev => prev.map(item => item.id === message.id ? { ...message, deliveryStatus: 'failed' } : item));
            toast.error(error?.message || 'Message could not be sent. Please try again.');
        }
    };

    const handleSendMessage = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!effectiveUserId || (!inputText.trim() && pendingAttachments.length === 0)) return;
        let roomId = activeConversationId;
        if (!roomId && pendingTargetUserId) {
            try {
                const room = await api.getOrCreateDirectChat(pendingTargetUserId, resolvedSchoolId);
                roomId = room.id;
                setActiveConversationId(room.id);
                if (socket) socket.emit('join-chat-room', room.id);
            } catch (err: any) { toast.error(err?.message || 'Could not start chat'); return; }
        }
        if (!roomId) return;
        const typedText = inputText.trim();
        const text = replyingTo
            ? `↪ Reply to ${replyingTo.sender?.name || 'message'}: ${String(replyingTo.content || replyingTo.mediaUrl || 'Attachment').slice(0, 180)}\\n\\n${typedText}`
            : typedText;
        const attachments = [...pendingAttachments];
        attachments.forEach(att => URL.revokeObjectURL(att.previewUrl));
        setInputText('');
        setReplyingTo(null);
        setPendingAttachments([]);
        setShowEmojiPicker(false);
        setIsUploading(attachments.length > 0);
        if (socket) socket.emit('typing', { roomId, userId: effectiveUserId, isTyping: false });
        const sender = {
            id: effectiveUserId,
            name: profile?.full_name || user?.full_name || user?.user_metadata?.full_name || 'You',
            avatarUrl: profile?.avatar_url || user?.avatar_url || user?.user_metadata?.avatar_url,
            role: user?.role
        };
        const sendOne = async (messageContent: string, type: string, mediaUrl?: string) => {
            const optimisticId = 'optimistic-' + Date.now() + '-' + (++optimisticMessageSequenceRef.current);
            const optimisticMessage = { id: optimisticId, content: messageContent, senderId: effectiveUserId, createdAt: new Date().toISOString(), type, mediaUrl, sender, deliveryStatus: 'sending' };
            outgoingMessagesRef.current.set(optimisticId, optimisticMessage);
            setMessages(prev => [...prev, optimisticMessage]);
            scrollToLatestMessage('smooth');
            try {
                const saved: any = await api.sendMessage({ conversation_id: roomId, sender_id: effectiveUserId, content: messageContent, type, media_url: mediaUrl });
                outgoingMessagesRef.current.delete(optimisticId);
                const confirmed = saved?.id ? {
                    id: saved.id, content: saved.content ?? messageContent, senderId: saved.sender_id || effectiveUserId,
                    createdAt: saved.created_at || optimisticMessage.createdAt, type: saved.type || type, mediaUrl: saved.media_url || mediaUrl,
                    sender: { id: saved.sender?.id || effectiveUserId, name: saved.sender?.student_profile?.display_name || saved.sender?.full_name || sender.name, avatarUrl: saved.sender?.avatar_url || sender.avatarUrl, role: saved.sender?.role || sender.role },
                    deliveryStatus: 'sent'
                } : { ...optimisticMessage, deliveryStatus: 'sent' };
                setMessages(prev => {
                    if (prev.some(message => message.id === confirmed.id)) return prev.filter(message => message.id !== optimisticId);
                    return prev.map(message => message.id === optimisticId ? confirmed : message);
                });
            } catch (error) {
                outgoingMessagesRef.current.set(optimisticId, { ...optimisticMessage, deliveryStatus: 'failed' });
                setMessages(prev => prev.map(message => message.id === optimisticId ? { ...message, deliveryStatus: 'failed' } : message));
                throw error;
            }
        };
        try {
            if (text) await sendOne(text, 'text');
            for (const att of attachments) {
                const uploadResult: any = await api.uploadFile(att.file);
                const publicUrl = uploadResult.publicUrl || uploadResult.url;
                if (!publicUrl) { toast.error('Failed to upload ' + att.file.name); continue; }
                await sendOne(att.file.name, att.type, publicUrl);
            }
        } catch (err: any) { toast.error('Message not sent: ' + (err?.message || 'Please try again.')); }
        finally { setIsUploading(false); }
    };

    const updateChatPreference = async (conv: any, preference: { pinned?: boolean; archived?: boolean; mutedUntil?: string | null }) => {
        try {
            const result = await api.updateChatRoomPreferences(conv.id, preference);
            setConversations(prev => prev.map(item => item.id === conv.id ? {
                ...item,
                isPinned: result.is_pinned ?? item.isPinned,
                archivedAt: result.archived_at ?? (preference.archived === false ? null : item.archivedAt),
                mutedUntil: result.muted_until ?? (preference.mutedUntil === null ? null : item.mutedUntil)
            } : item));
            setChatMenuId(null);
            toast.success(preference.pinned !== undefined ? (preference.pinned ? 'Chat pinned.' : 'Chat unpinned.') : preference.archived !== undefined ? (preference.archived ? 'Chat archived.' : 'Chat restored.') : (preference.mutedUntil ? 'Chat muted.' : 'Chat unmuted.'));
        } catch (error: any) {
            toast.error(error?.message || 'Could not update chat.');
        }
    };

    const visibleMessages = messageSearchQuery.trim()
        ? messages.filter(message => String(message.content || '').toLowerCase().includes(messageSearchQuery.trim().toLowerCase()))
        : messages;

    const filteredConversations = conversations.filter(c => {
        const matchesSearch = c.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
            c.lastMessage?.toLowerCase().includes(searchQuery.toLowerCase());
        const matchesFilter = chatFilter === 'all'
            ? !c.archivedAt
            : chatFilter === 'archived'
                ? Boolean(c.archivedAt)
                : !c.archivedAt && (chatFilter === 'unread' ? c.unreadCount > 0 : c.isGroup);
        return matchesSearch && matchesFilter;
    }).sort((a, b) => Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned)));

    const hasTarget    = !!activeConversationId || isPendingChat || !!forceChatPanel;
    const showSidebar  = !hasTarget && !isMobileView;
    const showChat     = hasTarget || !isMobileView;

    // ── Render ───────────────────────────────────────────────────────────────
    return (
        <div className="flex h-full min-h-0 min-w-0 w-full overflow-hidden bg-white/80 backdrop-blur-md rounded-2xl shadow-lg border border-white/60">

            {/* ── Standalone sidebar (only when no active conversation on desktop) ── */}
            {showSidebar && (
                <div className={`flex flex-col border-r border-gray-100/80 bg-white/60 backdrop-blur-sm ${activeConversationId ? 'hidden lg:flex w-80' : 'w-full lg:w-80'}`}>
                    <div className="p-4 border-b border-gray-100/80 bg-white/40 backdrop-blur-sm">
                        <div className="relative">
                            <svg className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                            </svg>
                            <input
                                type="text"
                                placeholder="Search chats..."
                                className="w-full pl-10 pr-4 py-2.5 bg-white/70 border border-gray-200/60 rounded-xl text-sm focus:ring-2 focus:ring-indigo-100 focus:border-indigo-300 transition-all outline-none backdrop-blur-sm"
                                style={{ minHeight: 44 }}
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                            />
                        </div>
                        <div className="flex gap-2 mt-3" role="group" aria-label="Filter chats">
                            {([
                                ['all', 'All'],
                                ['unread', 'Unread'],
                                ['groups', 'Groups'],
                                ['archived', 'Archived']
                            ] as const).map(([filter, label]) => (
                                <button
                                    key={filter}
                                    type="button"
                                    onClick={() => setChatFilter(filter)}
                                    aria-pressed={chatFilter === filter}
                                    className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${chatFilter === filter ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className="flex-1 overflow-y-auto custom-scrollbar">
                        {loadingConversations ? <SidebarSkeleton /> : filteredConversations.length === 0 ? (
                            <div className="flex flex-col items-center justify-center h-full p-8 text-center">
                                <div className="w-14 h-14 bg-gray-100 rounded-full flex items-center justify-center mb-3">
                                    <svg className="w-6 h-6 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                                    </svg>
                                </div>
                                <p className="text-sm text-gray-400 font-medium">No conversations yet</p>
                            </div>
                        ) : (
                            filteredConversations.map(conv => (
                                <div key={conv.id} className={`flex items-center border-b border-gray-50/80 last:border-0 ${activeConversationId === conv.id ? 'bg-white/70' : 'hover:bg-white/60'}`}>
                                <button
                                    onClick={() => setActiveConversationId(conv.id)}
                                    style={{ touchAction: 'manipulation' }}
                                    className="flex min-w-0 flex-1 items-start gap-3 p-4 text-left"
                                >
                                    <div className="flex items-start gap-3">
                                        <div className="relative flex-shrink-0">
                                            <img src={conv.avatar} alt={conv.name} className="w-11 h-11 rounded-full object-cover ring-2 ring-white shadow-sm" />
                                            {conv.unreadCount > 0 && (
                                                <span className="absolute -top-1 -right-1 w-5 h-5 bg-red-500 text-white text-xs font-bold flex items-center justify-center rounded-full ring-2 ring-white">
                                                    {conv.unreadCount > 9 ? '9+' : conv.unreadCount}
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <div className="flex justify-between items-baseline mb-0.5">
                                                <h4 className={`text-sm font-semibold truncate ${conv.unreadCount > 0 ? 'text-gray-900' : 'text-gray-700'}`}>{conv.name}</h4>
                                                <span className="text-xs text-gray-400 font-medium ml-1 flex-shrink-0">{conv.time}</span>
                                            </div>
                                            <p className={`text-xs truncate ${conv.unreadCount > 0 ? 'text-gray-800 font-semibold' : 'text-gray-400'}`}>{conv.lastMessage}</p>
                                        </div>
                                    </div>
                                </button>
                                <div className="relative mr-2 flex-shrink-0">
                                    <button type="button" aria-label={`Chat options for ${conv.name}`} onClick={() => setChatMenuId(chatMenuId === conv.id ? null : conv.id)} className="rounded-lg px-3 py-2 text-gray-400 hover:bg-gray-100 hover:text-gray-700">•••</button>
                                    {chatMenuId === conv.id && (
                                        <div className="absolute right-0 top-10 z-40 w-44 rounded-xl border border-gray-100 bg-white p-1 shadow-xl">
                                            <button type="button" onClick={() => updateChatPreference(conv, { pinned: !conv.isPinned })} className="w-full rounded-lg px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50">{conv.isPinned ? 'Unpin chat' : 'Pin chat'}</button>
                                            <button type="button" onClick={() => updateChatPreference(conv, { archived: !conv.archivedAt })} className="w-full rounded-lg px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50">{conv.archivedAt ? 'Restore chat' : 'Archive chat'}</button>
                                            <button type="button" onClick={() => updateChatPreference(conv, { mutedUntil: conv.mutedUntil ? null : new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString() })} className="w-full rounded-lg px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50">{conv.mutedUntil ? 'Unmute chat' : 'Mute for 8 hours'}</button>
                                            <button type="button" onClick={() => { api.markChatRoomAsUnread(conv.id).then(() => { setChatMenuId(null); toast.success('Marked as unread.'); }).catch((error: any) => toast.error(error?.message || 'Could not mark unread.')); }} className="w-full rounded-lg px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50">Mark as unread</button>
                                        </div>
                                    )}
                                </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            )}

            {/* ── Chat area ─────────────────────────────────────────────────────── */}
            {showChat && (
                <div className="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden bg-gray-50/40">
                    {(activeConversationId || isPendingChat) ? (
                        <>
                            {/* ── Chat header ───────────────────────────────────────── */}
                            {!hideHeader && (
                                <div className="px-4 py-3 bg-white/90 backdrop-blur-md border-b border-gray-100/80 flex items-center justify-between shadow-sm flex-shrink-0 z-10">
                                    <div className="flex items-center gap-3">
                                        <button
                                            onClick={() => {
                                                if (onBack) { onBack(); }
                                                else if (navigateTo) { navigateTo('messages', 'Messages', {}); }
                                                else { setActiveConversationId(null); }
                                            }}
                                            className="min-w-[44px] min-h-[44px] flex items-center justify-center text-gray-500 hover:bg-gray-100 rounded-full transition-colors flex-shrink-0"
                                            aria-label="Back"
                                        >
                                            <ChevronLeftIcon className="w-5 h-5" />
                                        </button>
                                        <div className="relative flex-shrink-0">
                                            <img
                                                src={
                                                    isPendingChat && pendingTargetAvatar
                                                        ? pendingTargetAvatar
                                                        : activeRoomDetails?.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(isPendingChat ? (pendingTargetName || 'Chat') : (activeRoomDetails?.name || 'Chat'))}&background=random`
                                                }
                                                alt="Chat"
                                                className="w-9 h-9 rounded-full object-cover ring-2 ring-white shadow-sm"
                                            />
                                            {!isPendingChat && !(activeRoomDetails?.is_group || activeRoomDetails?.isGroup || activeRoomDetails?.type === 'group') && (() => {
                                                const otherParticipant = activeRoomDetails?.participants?.find((participant: any) => (participant.user_id || participant.userId) !== effectiveUserId);
                                                const otherUserId = otherParticipant?.user_id || otherParticipant?.userId;
                                                return otherUserId && onlineUserIds.includes(otherUserId)
                                                    ? <span className="absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full bg-emerald-500 ring-2 ring-white" aria-label="Online" />
                                                    : null;
                                            })()}
                                        </div>
                                        <div>
                                            <h3 className="font-bold text-gray-800 text-sm leading-tight">
                                                {isPendingChat
                                                    ? (pendingTargetName || 'New Chat')
                                                    : (activeRoomDetails?.displayName || activeRoomDetails?.name || 'Chat')}
                                            </h3>
                                            {!(activeRoomDetails?.is_group || activeRoomDetails?.isGroup || activeRoomDetails?.type === 'group') && (() => {
                                                const otherParticipant = activeRoomDetails?.participants?.find((participant: any) => (participant.user_id || participant.userId) !== effectiveUserId);
                                                const otherUserId = otherParticipant?.user_id || otherParticipant?.userId;
                                                return otherUserId && onlineUserIds.includes(otherUserId)
                                                    ? <p className="text-[11px] font-medium text-emerald-600">Online</p>
                                                    : null;
                                            })()}
                                            {(activeRoomDetails?.is_group || activeRoomDetails?.isGroup || activeRoomDetails?.type === 'group') && (
                                                <div className="flex items-center gap-2 mt-1">
                                                    <button type="button" onClick={openGroupManager} className="px-3 py-2 rounded-xl text-xs font-semibold text-indigo-600 bg-indigo-50 hover:bg-indigo-100">Members</button>
                                                    <span className="text-[11px] text-emerald-600 font-medium">
                                                        {(activeRoomDetails?.participants || []).filter((participant: any) => {
                                                            const memberId = participant.user_id || participant.userId;
                                                            return memberId && onlineUserIds.includes(memberId);
                                                        }).length} online
                                                    </span>
                                                </div>
                                            )}
                                            {!isPendingChat && activeConversationId && (
                                                <button
                                                    type="button"
                                                    onClick={async () => {
                                                        try {
                                                            await api.markRoomAsUnread(activeConversationId);
                                                            toast.success('Conversation marked as unread');
                                                        } catch {
                                                            toast.error('Could not mark conversation as unread');
                                                        }
                                                    }}
                                                    className="ml-2 px-3 py-2 rounded-xl text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200"
                                                >
                                                    Mark unread
                                                </button>
                                            )}
                                            {recordingUserIds.length > 0 ? (
                                                 <p className="text-xs text-red-500 font-medium">Recording audio…</p>
                                             ) : typingUsers.length > 0 ? (
                                                <p className="text-xs text-green-500 font-medium">typing…</p>
                                            ) : isPendingChat ? (
                                                <p className="text-xs text-gray-400">Send a message to start chatting</p>
                                            ) : null}
                                        </div>
                                    </div>
                                </div>
                            )}

                            <div className="px-4 py-2 bg-white/80 border-b border-gray-100 flex items-center gap-2">
                                <div className="relative flex-1">
                                    <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                                        <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
                                    </svg>
                                    <input
                                        type="search"
                                        value={messageSearchQuery}
                                        onChange={event => setMessageSearchQuery(event.target.value)}
                                        placeholder="Search messages in this chat"
                                        aria-label="Search messages in this chat"
                                        className="w-full h-10 pl-9 pr-3 rounded-xl bg-gray-50 border border-gray-200 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                                    />
                                </div>
                                {messageSearchQuery && (
                                    <button type="button" onClick={() => setMessageSearchQuery('')} className="px-3 py-2 text-xs font-semibold text-gray-500 hover:text-gray-800">Clear</button>
                                )}
                            </div>

                            {showGroupManager && (
                                <div className="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-3" role="dialog" aria-modal="true" aria-label="Manage group members">
                                    <div className="w-full max-w-md max-h-[85%] overflow-hidden rounded-2xl bg-white shadow-2xl flex flex-col">
                                        <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
                                            <div>
                                                <h3 className="font-semibold text-gray-900">Group members</h3>
                                                <p className="text-xs text-gray-500">Add people or remove existing members</p>
                                            </div>
                                            <button type="button" onClick={() => setShowGroupManager(false)} className="w-9 h-9 rounded-full hover:bg-gray-100 text-gray-500" aria-label="Close">✕</button>
                                        </div>
                                        <div className="flex-1 overflow-y-auto p-4 space-y-3">
                                            {loadingGroupManager ? <p className="text-sm text-gray-500">Loading members…</p> : (
                                                <>
                                                    <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Current members</p>
                                                    {(activeRoomDetails?.participants || []).map((participant: any) => {
                                                        const person = participant.user || {};
                                                        const memberId = participant.user_id || participant.userId;
                                                        const isCreator = memberId === activeRoomDetails?.creator_id;
                                                        return (
                                                            <div key={memberId} className="flex items-center justify-between gap-3 py-1">
                                                                <div className="min-w-0">
                                                                    <p className="text-sm font-medium text-gray-800 truncate">{person.full_name || person.name || 'Group member'}</p>
                                                                    <p className="text-xs text-gray-400">{participant.role || 'member'}{isCreator ? ' · Creator' : ''}</p>
                                                                </div>
                                                                {!isCreator && <button type="button" onClick={() => removeGroupMemberFromRoom(memberId)} className="text-xs font-semibold text-red-600 px-2 py-1 rounded-lg hover:bg-red-50">Remove</button>}
                                                            </div>
                                                        );
                                                    })}
                                                    <div className="border-t border-gray-100 pt-3">
                                                        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">Add members</p>
                                                        {groupDirectory.length ? groupDirectory.map((person: any) => (
                                                            <label key={person.userId} className="flex items-center gap-3 py-2 text-sm text-gray-700">
                                                                <input type="checkbox" checked={selectedGroupMemberIds.includes(person.userId)} onChange={event => setSelectedGroupMemberIds(prev => event.target.checked ? [...prev, person.userId] : prev.filter(id => id !== person.userId))} />
                                                                <span className="min-w-0 truncate">{person.name || person.fullName || 'School member'} <span className="text-xs text-gray-400">· {person.role || 'Member'}</span></span>
                                                            </label>
                                                        )) : <p className="text-xs text-gray-400">No additional contacts are available.</p>}
                                                    </div>
                                                </>
                                            )}
                                        </div>
                                        <div className="border-t border-gray-100 p-3 flex justify-end gap-2">
                                            <button type="button" onClick={() => setShowGroupManager(false)} className="px-4 py-2 rounded-xl text-sm text-gray-600 hover:bg-gray-100">Close</button>
                                            <button type="button" onClick={addSelectedGroupMembers} disabled={savingGroupMembers || !selectedGroupMemberIds.length} className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold disabled:opacity-50">{savingGroupMembers ? 'Adding…' : 'Add selected'}</button>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {messageSelectionMode && (
                                <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-indigo-100 bg-indigo-50">
                                    <span className="text-sm font-semibold text-indigo-800">{selectedMessageIds.length} selected</span>
                                    <div className="flex items-center gap-2">
                                        <button type="button" onClick={copySelectedMessages} disabled={!selectedMessageIds.length} className="px-3 py-2 rounded-lg bg-white text-indigo-700 text-xs font-semibold disabled:opacity-40">Copy selected</button>
                                        <button type="button" onClick={() => { setSelectedMessageIds([]); setMessageSelectionMode(false); }} className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-600">Cancel</button>
                                    </div>
                                </div>
                            )}

                            {/* ── Messages scrollable area ───────────────────────────── */}
                            <div ref={messageScrollRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar px-4 pt-4 pb-2">
                                {loadingMessages ? (
                                    <MessageSkeleton themeLight={theme.light} />
                                ) : messages.length === 0 ? (
                                    <div className="flex flex-col items-center justify-center h-full text-center p-8">
                                        <div className="w-16 h-16 bg-white rounded-full flex items-center justify-center mb-4 shadow-sm ring-1 ring-gray-100">
                                            <svg className="w-7 h-7 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                                            </svg>
                                        </div>
                                        <p className="text-sm font-semibold text-gray-500 mb-1">No messages yet</p>
                                        <p className="text-xs text-gray-400">Say hello to get the conversation started!</p>
                                    </div>
                                ) : (
                                    <div className="space-y-1">
                                        {hasMoreMessages && (
                                            <div className="flex justify-center py-2">
                                                <button
                                                    type="button"
                                                    onClick={loadOlderMessages}
                                                    disabled={loadingOlderMessages}
                                                    className="px-3 py-2 rounded-full bg-white border border-gray-200 text-xs font-semibold text-gray-600 shadow-sm disabled:opacity-60"
                                                >
                                                    {loadingOlderMessages ? 'Loading earlier messages…' : 'Load earlier messages'}
                                                </button>
                                            </div>
                                        )}
                                        {messageSearchQuery && visibleMessages.length === 0 && (
                                            <div className="py-10 text-center text-sm text-gray-500">
                                                No matching messages in the messages currently loaded.
                                            </div>
                                        )}
                                        {visibleMessages.map((msg, idx) => {
                                            const isMe       = msg.senderId === effectiveUserId;
                                            const first      = isFirstInGroup(visibleMessages, idx);
                                            const last       = isLastInGroup(visibleMessages, idx);
                                            const msgDate    = new Date(msg.createdAt);
                                            const msgReactions: Array<{ userId: string; emoji: string }> = Array.isArray(msg.reactions) ? msg.reactions : [];
                                            const reactionCounts = msgReactions.reduce((acc: Record<string, number>, reaction) => { acc[reaction.emoji] = (acc[reaction.emoji] || 0) + 1; return acc; }, {});

                                            // Date separator
                                            const prevDate   = idx > 0 ? new Date(visibleMessages[idx - 1].createdAt) : null;
                                            const showDate   = !prevDate || !isSameDay(prevDate, msgDate);

                                            // Bubble shape: rounded corners, "tail" only on last in group
                                            const bubbleRadius = isMe
                                                ? `rounded-2xl ${last ? 'rounded-tr-sm' : 'rounded-tr-2xl'} rounded-tl-2xl rounded-bl-2xl`
                                                : `rounded-2xl rounded-tr-2xl ${last ? 'rounded-tl-sm' : 'rounded-tl-2xl'} rounded-br-2xl`;

                                            return (
                                                <React.Fragment key={msg.id || idx}>
                                                    {/* Date separator */}
                                                    {showDate && (
                                                        <div className="flex items-center gap-3 my-4">
                                                            <div className="flex-1 h-px bg-gray-200/60" />
                                                            <span className="text-xs text-gray-400 font-medium px-2 flex-shrink-0">
                                                                {formatDateLabel(msgDate)}
                                                            </span>
                                                            <div className="flex-1 h-px bg-gray-200/60" />
                                                        </div>
                                                    )}

                                                    {/* Message row */}
                                                    <motion.div
                                                        layout="position"
                                                        initial={{ opacity: 0, y: 14, scale: 0.96 }}
                                                        animate={{ opacity: 1, y: 0, scale: 1 }}
                                                        transition={{ type: 'spring', stiffness: 460, damping: 34, mass: 0.72 }}
                                                        className={`flex ${isMe ? 'justify-end' : 'justify-start'} items-end gap-2 ${first && idx > 0 && !showDate ? 'mt-3' : ''}`}
                                                    >
                                                        {/* Left avatar — only for received, only on last in group */}
                                                        {!isMe && (
                                                            <div className="w-7 flex-shrink-0 self-end mb-0.5">
                                                                {last ? (
                                                                    <img
                                                                        src={msg.sender?.avatarUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(msg.sender?.name || '?')}&background=random&size=32`}
                                                                        className="w-7 h-7 rounded-full object-cover ring-1 ring-white shadow-sm"
                                                                        alt={msg.sender?.name}
                                                                    />
                                                                ) : (
                                                                    <div className="w-7 h-7" />
                                                                )}
                                                            </div>
                                                        )}

                                                        <div className={`max-w-[72%] lg:max-w-[60%] flex flex-col ${isMe ? 'items-end' : 'items-start'} gap-0.5`}>
                                                            {/* Sender name — only for received, only first in group */}
                                                            {!isMe && first && (
                                                                <span className="text-xs text-gray-400 font-medium ml-1">{msg.sender?.name}</span>
                                                            )}

                                                            {/* Bubble */}
                                                            <div
                                                                onClick={() => { if (messageSelectionMode) toggleMessageSelection(msg); }}
                                                                onContextMenu={event => { event.preventDefault(); clearLongPressTimer(); setContextMessage(msg); }}
                                                                onTouchStart={event => startMessageLongPress(msg, event)}
                                                                onTouchMove={moveMessageLongPress}
                                                                onTouchEnd={() => { clearLongPressTimer(); touchStartPositionRef.current = null; }}
                                                                onTouchCancel={() => { clearLongPressTimer(); touchStartPositionRef.current = null; }}
                                                                onMouseLeave={clearLongPressTimer}
                                                                style={{ userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', touchAction: 'pan-y' }}
                                                                aria-label="Hold message for actions"
                                                                className={`chat-bubble-in px-3.5 py-2.5 shadow-sm text-sm leading-relaxed ${bubbleRadius} ${selectedMessageIds.includes(msg.id) ? 'ring-2 ring-indigo-400 ring-offset-2' : ''} ${
                                                                isMe
                                                                    ? `${theme.bubble} text-white`
                                                                    : 'bg-white text-gray-800 border border-gray-100/80'
                                                            }`}>
                                                                {msg.type === 'image' && msg.mediaUrl && (
                                                                    <img
                                                                        src={msg.mediaUrl}
                                                                        alt="attachment"
                                                                        className="rounded-xl mb-1.5 max-w-full h-auto cursor-pointer hover:opacity-95 transition-opacity max-h-64 object-cover"
                                                                        onClick={() => window.open(msg.mediaUrl, '_blank')}
                                                                    />
                                                                )}
                                                                {msg.type === 'video' && msg.mediaUrl && (
                                                                    <video src={msg.mediaUrl} controls className="rounded-xl mb-1.5 max-w-full max-h-48" />
                                                                )}
                                                                {msg.type === 'audio' && msg.mediaUrl && (
                                                                    <audio src={msg.mediaUrl} controls preload="metadata" className="max-w-full mb-1.5" />
                                                                )}
                                                                {msg.type === 'document' && msg.mediaUrl && (
                                                                    <a href={msg.mediaUrl} target="_blank" rel="noopener noreferrer" download
                                                                        className={`flex items-center gap-2 mb-1.5 rounded-lg px-3 py-2 ${isMe ? 'bg-white/15 text-white' : 'bg-gray-50 text-indigo-700 border border-gray-200'}`}>
                                                                        <span className="text-lg" aria-hidden="true">📄</span>
                                                                        <span className="min-w-0 break-all underline">{msg.content || 'Download file'}</span>
                                                                    </a>
                                                                )}
                                                                {msg.content && msg.type !== 'document' && <span>{msg.content}</span>}
                                                            </div>

                                                            {(msg.is_pinned || msg.isPinned) && <span className="mt-1 px-1 text-[10px] font-semibold text-indigo-600">📌 Pinned message</span>}
                                                            {Object.keys(reactionCounts).length > 0 && (
                                                                <div className="mt-1 flex flex-wrap gap-1">
                                                                    {Object.entries(reactionCounts).map(([emoji, count]) => (
                                                                        <button key={emoji} type="button" onClick={() => toggleMessageReaction(msg, emoji)} className={`rounded-full border px-2 py-0.5 text-xs ${msgReactions.some(reaction => reaction.userId === effectiveUserId && reaction.emoji === emoji) ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-gray-200 bg-white text-gray-600'}`} aria-label={`${emoji} reaction, ${count} total`}>{emoji} {count}</button>
                                                                    ))}
                                                                </div>
                                                            )}
                                                            {isMe && msg.type === 'text' && !msg.is_deleted && (
                                                                <>
                                                                    <button type="button" onClick={() => editOwnMessage(msg)} className="mt-0.5 px-1 text-[10px] font-medium text-gray-400 hover:text-indigo-600">Edit</button>
                                                                    <button type="button" onClick={() => deleteOwnMessage(msg)} className="mt-0.5 px-1 text-[10px] font-medium text-gray-400 hover:text-red-600">Delete for everyone</button>
                                                                </>
                                                            )}
                                                            <button
                                                                type="button"
                                                                onClick={() => copyMessage(msg)}
                                                                className="mt-0.5 px-1 text-[10px] font-medium text-gray-400 hover:text-indigo-600 active:text-indigo-700"
                                                                aria-label="Copy message"
                                                            >
                                                                Copy
                                                            </button>

                                                            {/* Timestamp — only on last in group */}
                                                            {last && (
                                                                <div className={`flex items-center gap-1 px-1 ${isMe ? 'justify-end' : ''}`}>
                                                                    <span className="text-[10px] text-gray-400">
                                                                        {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                                    </span>
                                                                    {isMe && (msg.deliveryStatus === 'sending' ? <span className="text-[9px] text-gray-400">Sending</span> : msg.deliveryStatus === 'failed' ? <span className="flex items-center gap-1 text-[9px] text-red-500">Not sent <button type="button" onClick={() => retryFailedMessage(msg)} className="underline font-semibold" aria-label="Retry sending message">Retry</button></span> : <span className={`text-[12px] leading-none font-semibold ${msg.deliveryStatus === 'read' || msg.is_read ? 'text-sky-500' : 'text-gray-400'}`} aria-label={msg.deliveryStatus === 'read' || msg.is_read ? 'Read' : 'Sent'}>{msg.deliveryStatus === 'read' || msg.is_read ? '✓✓' : '✓'}</span>)}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </motion.div>
                                                </React.Fragment>
                                            );
                                        })}

                                        {/* Typing indicator — lateral wave, not bounce */}
                                        {typingUsers.length > 0 && (
                                            <div className="flex justify-start items-end gap-2 mt-3">
                                                <div className="w-7 flex-shrink-0" />
                                                <div className="bg-white border border-gray-100/80 rounded-2xl rounded-tl-sm px-4 py-3 shadow-sm">
                                                    <div className="flex items-center gap-2">
                                                        <div className="flex items-center gap-1">
                                                            <div className="chat-typing-dot w-2 h-2 bg-gray-400 rounded-full" />
                                                            <div className="chat-typing-dot w-2 h-2 bg-gray-400 rounded-full" />
                                                            <div className="chat-typing-dot w-2 h-2 bg-gray-400 rounded-full" />
                                                        </div>
                                                        <span className="text-xs text-gray-500">Typing…</span>
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        <div className="h-1" />
                                    </div>
                                )}
                            </div>

                            <AnimatePresence>
                                {contextMessage && (
                                    <motion.div
                                        className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-slate-950/35 p-3"
                                        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                                        onClick={() => setContextMessage(null)}
                                    >
                                        <motion.div
                                            role="dialog" aria-modal="true" aria-label="Message actions"
                                            className="w-full max-w-sm rounded-2xl bg-white p-3 shadow-2xl border border-gray-100"
                                            initial={{ y: 24, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 16, opacity: 0 }}
                                            onClick={event => event.stopPropagation()}
                                        >
                                            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-gray-200 sm:hidden" />
                                            <p className="px-2 pb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">Message options</p>
                                            <button type="button" onClick={() => { copyMessage(contextMessage); setContextMessage(null); }} className="w-full rounded-xl px-3 py-3 text-left text-sm font-medium text-gray-700 hover:bg-gray-50">Copy message</button>
                                            <button type="button" onClick={() => { setReplyingTo(contextMessage); setContextMessage(null); }} className="w-full rounded-xl px-3 py-3 text-left text-sm font-medium text-gray-700 hover:bg-gray-50">Reply to message</button>
                                            <button type="button" onClick={() => openForwardPicker(contextMessage)} className="w-full rounded-xl px-3 py-3 text-left text-sm font-medium text-gray-700 hover:bg-gray-50">Forward message</button>
                                            <div className="flex items-center justify-around rounded-xl bg-gray-50 px-2 py-2">
                                                {['👍', '❤️', '😂', '😮', '😢', '🙏', '👏', '🎉'].map(emoji => <button key={emoji} type="button" onClick={() => { toggleMessageReaction(contextMessage, emoji); setContextMessage(null); }} className="rounded-lg p-1.5 text-xl hover:bg-white" aria-label={`React ${emoji}`}>{emoji}</button>)}
                                            </div>
                                            <button type="button" onClick={() => toggleMessagePin(contextMessage)} className="w-full rounded-xl px-3 py-3 text-left text-sm font-medium text-gray-700 hover:bg-gray-50">{contextMessage.is_pinned || contextMessage.isPinned ? 'Unpin message' : 'Pin message'}</button>
                                            <button type="button" onClick={() => { setInfoMessage(contextMessage); setContextMessage(null); }} className="w-full rounded-xl px-3 py-3 text-left text-sm font-medium text-gray-700 hover:bg-gray-50">Message information</button>
                                            <button type="button" onClick={() => { setMessageSelectionMode(true); setSelectedMessageIds([contextMessage.id]); setContextMessage(null); }} className="w-full rounded-xl px-3 py-3 text-left text-sm font-medium text-gray-700 hover:bg-gray-50">Select message</button>
                                            {contextMessage.senderId === effectiveUserId && contextMessage.type === 'text' && !contextMessage.is_deleted && (
                                                <>
                                                    <button type="button" onClick={() => { editOwnMessage(contextMessage); setContextMessage(null); }} className="w-full rounded-xl px-3 py-3 text-left text-sm font-medium text-gray-700 hover:bg-gray-50">Edit message</button>
                                                    <button type="button" onClick={() => { deleteOwnMessage(contextMessage); setContextMessage(null); }} className="w-full rounded-xl px-3 py-3 text-left text-sm font-medium text-red-600 hover:bg-red-50">Delete for everyone</button>
                                                </>
                                            )}
                                            <button type="button" onClick={() => setContextMessage(null)} className="mt-1 w-full rounded-xl bg-gray-100 px-3 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-200">Cancel</button>
                                        </motion.div>
                                    </motion.div>
                                )}
                            </AnimatePresence>

                            <AnimatePresence>
                                {forwardingMessage && (
                                    <motion.div className="fixed inset-0 z-[85] flex items-end sm:items-center justify-center bg-slate-950/40 p-3" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setForwardingMessage(null)}>
                                        <motion.div role="dialog" aria-modal="true" aria-label="Forward message" className="w-full max-w-sm max-h-[75vh] overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl" initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 12, opacity: 0 }} onClick={event => event.stopPropagation()}>
                                            <div className="mb-3 flex items-center justify-between"><h3 className="font-semibold text-gray-900">Forward to…</h3><button type="button" onClick={() => setForwardingMessage(null)} className="rounded-lg px-2 py-1 text-gray-500">✕</button></div>
                                            {loadingForwardRooms ? <p className="py-6 text-center text-sm text-gray-500">Loading chats…</p> : forwardRooms.length ? forwardRooms.map((room: any) => {
                                                const other = room.participants?.find((participant: any) => participant.user_id !== effectiveUserId)?.user;
                                                const name = room.is_group || room.type === 'group' ? room.name : (other?.student_profile?.display_name || other?.full_name || room.name || 'Chat');
                                                return <button key={room.id} type="button" onClick={() => forwardMessageToRoom(room)} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left hover:bg-gray-50"><span className="flex h-9 w-9 items-center justify-center rounded-full bg-indigo-100 text-sm font-semibold text-indigo-700">{String(name || 'C').slice(0,1).toUpperCase()}</span><span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-800">{name}</span><span className="text-xs text-indigo-600">Forward</span></button>;
                                            }) : <p className="py-6 text-center text-sm text-gray-500">No chats available.</p>}
                                        </motion.div>
                                    </motion.div>
                                )}
                                {infoMessage && (
                                    <motion.div className="fixed inset-0 z-[86] flex items-end sm:items-center justify-center bg-slate-950/40 p-3" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setInfoMessage(null)}>
                                        <motion.div role="dialog" aria-modal="true" aria-label="Message information" className="w-full max-w-sm rounded-2xl bg-white p-4 shadow-2xl" initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 12, opacity: 0 }} onClick={event => event.stopPropagation()}>
                                            <div className="mb-3 flex items-center justify-between"><h3 className="font-semibold text-gray-900">Message information</h3><button type="button" onClick={() => setInfoMessage(null)} className="rounded-lg px-2 py-1 text-gray-500">✕</button></div>
                                            <div className="space-y-3 text-sm"><div><p className="text-xs text-gray-400">Sent by</p><p className="font-medium text-gray-800">{infoMessage.sender?.name || (infoMessage.senderId === effectiveUserId ? 'You' : 'User')}</p></div><div><p className="text-xs text-gray-400">Sent</p><p className="font-medium text-gray-800">{infoMessage.createdAt ? new Date(infoMessage.createdAt).toLocaleString() : 'Time unavailable'}</p></div><div><p className="text-xs text-gray-400">Type</p><p className="font-medium capitalize text-gray-800">{infoMessage.type || 'text'}</p></div><div><p className="text-xs text-gray-400">Status</p><p className="font-medium text-gray-800">{infoMessage.deliveryStatus || (infoMessage.senderId === effectiveUserId ? 'Sent' : 'Received')}</p></div>{(infoMessage.is_edited || infoMessage.isEdited) && <p className="text-xs text-gray-500">Edited</p>}</div>
                                        </motion.div>
                                    </motion.div>
                                )}
                            </AnimatePresence>

                            {/* The composer is a fixed flex footer; only the message list scrolls. */}
                            <div
                                className="flex-shrink-0 relative z-20 bg-white/95 backdrop-blur-md border-t border-gray-200/80 shadow-[0_-4px_16px_rgba(15,23,42,0.04)]"
                                style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
                            >
                                {replyingTo && (
                                    <div className="mx-3 mt-3 flex items-center gap-3 rounded-xl border-l-4 border-indigo-500 bg-indigo-50/80 px-3 py-2">
                                        <div className="min-w-0 flex-1">
                                            <p className="text-xs font-semibold text-indigo-700">Replying to {replyingTo.sender?.name || 'message'}</p>
                                            <p className="truncate text-xs text-gray-600">{String(replyingTo.content || replyingTo.mediaUrl || 'Attachment')}</p>
                                        </div>
                                        <button type="button" onClick={() => setReplyingTo(null)} className="rounded-lg px-2 py-1 text-sm text-gray-500 hover:bg-white" aria-label="Cancel reply">✕</button>
                                    </div>
                                )}
                                {/* Attachment previews */}
                                {pendingAttachments.length > 0 && (
                                    <div className="flex gap-2 overflow-x-auto px-3 pt-3 pb-1 custom-scrollbar">
                                        {pendingAttachments.map((att, i) => (
                                            <div key={i} className="relative flex-shrink-0">
                                                {att.type === 'image'
                                                    ? <img src={att.previewUrl} alt="preview" className="w-16 h-16 object-cover rounded-xl border border-gray-200 shadow-sm" />
                                                    : <div className="w-16 h-16 bg-gray-100 rounded-xl flex flex-col items-center justify-center border border-gray-200 text-[10px] text-gray-600 px-1 text-center">
                                                        <span className="text-lg" aria-hidden="true">{att.type === 'video' ? '▶' : att.type === 'audio' ? '🎤' : '📄'}</span>
                                                        <span className="truncate w-full">{att.file.name}</span>
                                                      </div>
                                                }
                                                {/* Always-visible remove button — 28px, safe for thumb */}
                                                <button
                                                    onClick={() => setPendingAttachments(prev => {
                                                        URL.revokeObjectURL(prev[i].previewUrl);
                                                        return prev.filter((_, j) => j !== i);
                                                    })}
                                                    className="absolute -top-2 -right-2 w-6 h-6 bg-gray-800/80 text-white rounded-full flex items-center justify-center text-xs leading-none shadow-md"
                                                    aria-label="Remove attachment"
                                                    style={{ touchAction: 'manipulation' }}
                                                >
                                                    ×
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {/* Emoji picker — positioned ABOVE input bar, never clipped */}
                                <AnimatePresence>
                                    {showEmojiPicker && (
                                        <motion.div
                                            ref={emojiPickerRef}
                                            initial={{ opacity: 0, scale: 0.95, y: 8 }}
                                            animate={{ opacity: 1, scale: 1, y: 0 }}
                                            exit={{ opacity: 0, scale: 0.95, y: 8 }}
                                            transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                                            className="absolute bottom-full left-2 mb-2 bg-white/95 backdrop-blur-sm rounded-2xl shadow-xl border border-gray-100/80 p-3 w-64 z-50"
                                        >
                                            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-1.5">
                                                {COMMON_EMOJIS.map(emoji => (
                                                    <motion.button
                                                        key={emoji}
                                                        whileHover={{ scale: 1.2 }}
                                                        whileTap={{ scale: 0.9 }}
                                                        type="button"
                                                        onClick={() => { setInputText(p => p + emoji); setShowEmojiPicker(false); }}
                                                        className="text-xl hover:bg-gray-100 rounded-lg p-1.5 transition-colors"
                                                        style={{ touchAction: 'manipulation' }}
                                                    >
                                                        {emoji}
                                                    </motion.button>
                                                ))}
                                            </div>
                                        </motion.div>
                                    )}
                                </AnimatePresence>

                                {/* Input form */}
                                <form
                                    onSubmit={handleSendMessage}
                                    className="flex items-center gap-1.5 mx-3 mt-2 mb-0 bg-gray-50/80 border border-gray-200/60 rounded-2xl px-2 py-1.5 focus-within:ring-2 focus-within:ring-indigo-100/80 focus-within:border-indigo-200 transition-all"
                                >
                                    {/* Emoji button — 44×44 touch target */}
                                    <button
                                        type="button"
                                        onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                                        className="min-w-[40px] min-h-[40px] flex items-center justify-center text-gray-400 hover:text-yellow-500 transition-colors flex-shrink-0 rounded-xl"
                                        aria-label="Emoji"
                                        style={{ touchAction: 'manipulation' }}
                                    >
                                        <HappyIcon className="w-5 h-5" />
                                    </button>

                                    {/* Attach button — 44×44 touch target */}
                                    <input type="file" ref={fileInputRef} className="hidden" multiple accept="image/*,video/mp4,video/webm,audio/mpeg,audio/wav,audio/webm,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv" onChange={handleFileSelect} />
                                    <button
                                        type="button"
                                        onClick={isRecordingVoice ? stopVoiceRecording : startVoiceRecording}
                                        disabled={isUploading}
                                        className={`min-w-[40px] min-h-[40px] flex items-center justify-center transition-colors flex-shrink-0 rounded-xl disabled:opacity-50 ${isRecordingVoice ? 'text-red-600 bg-red-50' : 'text-gray-400 hover:text-indigo-500'}`}
                                        aria-label={isRecordingVoice ? 'Stop voice recording' : 'Record voice message'}
                                        title={isRecordingVoice ? 'Stop recording' : 'Record voice message'}
                                        style={{ touchAction: 'manipulation' }}
                                    >
                                        {isRecordingVoice ? '■' : '🎤'}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => fileInputRef.current?.click()}
                                        disabled={isUploading}
                                        className="min-w-[40px] min-h-[40px] flex items-center justify-center text-gray-400 hover:text-indigo-500 transition-colors flex-shrink-0 rounded-xl disabled:opacity-50"
                                        aria-label="Attach file"
                                        style={{ touchAction: 'manipulation' }}
                                    >
                                        {isUploading
                                            ? <div className="w-4 h-4 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
                                            : <PaperclipIcon className="w-5 h-5" />
                                        }
                                    </button>

                                    {/* Text input */}
                                    <input
                                        type="text"
                                        value={inputText}
                                        onChange={e => handleTypingChange(e.target.value)}
                                        placeholder={isPendingChat ? `Message ${pendingTargetName || ''}…` : 'Type a message…'}
                                        className="flex-1 bg-transparent border-none focus:ring-0 text-sm text-gray-800 placeholder-gray-400 outline-none py-2 min-w-0"
                                        style={{ minHeight: 40 }}
                                        onFocus={() => scrollToLatestMessage('smooth')}
                                    />

                                    {/* Send button — smooth transition */}
                                    <motion.button
                                        whileTap={{ scale: 0.88 }}
                                        type="submit"
                                        disabled={(!inputText.trim() && pendingAttachments.length === 0) || isUploading}
                                        className={`min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl shadow transition-colors duration-150 ease-out flex-shrink-0 ${
                                            inputText.trim() || pendingAttachments.length > 0
                                                ? `${theme.primary} text-white`
                                                : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                                        }`}
                                        style={{ touchAction: 'manipulation' }}
                                        aria-label="Send"
                                    >
                                        <SendIcon className="w-4 h-4" />
                                    </motion.button>
                                </form>
                            </div>
                        </>
                    ) : (
                        /* No conversation selected — desktop placeholder */
                        <div className="flex-1 flex flex-col items-center justify-center text-center p-8 h-full">
                            <div className="w-24 h-24 bg-white/80 backdrop-blur-sm rounded-full flex items-center justify-center mb-6 shadow-md ring-1 ring-gray-100">
                                <svg className="w-10 h-10 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                                </svg>
                            </div>
                            <h2 className="text-lg font-bold text-gray-700 mb-1">Select a conversation</h2>
                            <p className="text-sm text-gray-400 max-w-xs">Pick a chat from the list or start a new one to begin messaging.</p>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default ChatScreen;
