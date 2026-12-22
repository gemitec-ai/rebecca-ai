/**
 * @fileoverview Firestore data converters for Bot, Admin, Campaign, and system collections.
 */

import { Timestamp, type DocumentData, type FirestoreDataConverter, type QueryDocumentSnapshot } from '@google-cloud/firestore';
import type { AdminRole, AdminUser, AdminUserStatus } from '@rebecca/types';
import {
  COLLECTIONS,
  type CampaignDoc,
  type CampaignSlot,
  type CampaignSlotStatus,
  type CampaignStatus,
  type FirestoreUser,
  type ImageDoc,
  type ListInteraction,
  type PersonaDoc,
  type ProcessedFollower,
  type RagMemory,
  type RateLimitDoc,
  type RawConversationLog,
  type SlotTimePeriod,
  type TimelinePost,
  type XApiStateDoc,
} from '../schema';
import {
  makePassThroughConverter,
  toIsoString,
  toOptionalString,
  toRequiredEnum,
  toRequiredFirestoreTimestamp,
  toRequiredLoungeIso,
  toRequiredString,
} from './converter.helpers';

/**
 * Converter for the `users` collection.
 * FirestoreUser fields are all JSON-safe, so no Timestamp translation is needed.
 */
export const userConverter: FirestoreDataConverter<FirestoreUser> = {
  toFirestore(user: FirestoreUser): DocumentData {
    return { ...user };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): FirestoreUser {
    const data = snapshot.data();
    return {
      id: snapshot.id,
      name: data['name'] ?? '',
      username: data['username'] ?? '',
      avatarUrl: data['avatarUrl'] ?? '',
      status: data['status'],
      firstSeen: toIsoString(data['firstSeen'] ?? data['first_seen']) ?? '',
      lastSeen: toIsoString(data['lastSeen'] ?? data['last_seen'] ?? data['last_reply_date']) ?? '',
      lastDreamedAt: toIsoString(data['lastDreamedAt'] ?? data['last_dreamed_at']) ?? undefined,
      coreProfile: data['coreProfile'] ?? {},
      working_memory: data['working_memory'],
      episodicBuffer: data['episodicBuffer'] ?? [],
      lastReplyDate: data['lastReplyDate'] ?? data['last_reply_date'],
      dailyReplyCount: data['dailyReplyCount'] ?? data['daily_reply_count'],
    };
  },
};

/**
 * Converter for the `conversation_logs` collection.
 * Translates the Firestore Timestamp `expireAt` ↔ ISO string on read/write.
 */
export const conversationLogConverter: FirestoreDataConverter<RawConversationLog> = {
  toFirestore(log: RawConversationLog): DocumentData {
    return {
      ...log,
      thought: log.thought ?? null,
      expireAt: log.expireAt ? Timestamp.fromDate(new Date(log.expireAt)) : null,
    };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): RawConversationLog {
    const data = snapshot.data();
    return {
      userId: data['userId'],
      userText: data['userText'],
      aiText: data['aiText'],
      thought: data['thought'],
      timestamp: data['timestamp'],
      expireAt: toIsoString(data['expireAt']) ?? '',
    };
  },
};

/**
 * Converter for the `timeline_history` collection.
 * Translates Firestore Timestamp `expireAt` ↔ ISO string on read/write.
 */
export const timelinePostConverter: FirestoreDataConverter<TimelinePost> = {
  toFirestore(post: TimelinePost): DocumentData {
    return {
      ...post,
      thought: post.thought ?? null,
      reposts: Number(post.reposts ?? 0),
      mediaUrls: post.mediaUrls ?? [],
      tweetId: post.tweetId ?? '',
      expireAt: post.expireAt ? Timestamp.fromDate(new Date(post.expireAt)) : null,
    };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): TimelinePost {
    const data = snapshot.data();
    return {
      text: String(data['text'] ?? ''),
      thought: data['thought'],
      tweetId: String(data['tweetId'] ?? ''),
      timestamp: String(data['timestamp'] ?? ''),
      expireAt: toIsoString(data['expireAt']) ?? '',
      status: data['status'],
      impressions: Number(data['impressions'] ?? 0),
      likes: Number(data['likes'] ?? 0),
      reposts: Number(data['reposts'] ?? 0),
      replies: Number(data['replies'] ?? 0),
      mediaUrls: (Array.isArray(data['mediaUrls']) ? data['mediaUrls'] : []) as string[],
      authorId: data['authorId'],
      authorName: data['authorName'],
      authorHandle: data['authorHandle'],
      authorAvatarUrl: data['authorAvatarUrl'],
      assetId: data['assetId'],
      postType: data['postType'],
      newsTitle: data['newsTitle'],
      newsEmbedding: data['newsEmbedding'],
      anniversaryTitle: data['anniversaryTitle'],
      poll: data['poll'],
      pollResultStatus: data['pollResultStatus'],
      pollResultTweetId: data['pollResultTweetId'],
    };
  },
};

/**
 * Converter for the `rag_memories` collection.
 * Note: the `embedding` field is stored as a Firestore VectorValue (via FieldValue.vector()),
 * not a plain number[]. Reads return the raw data; writes use the caller's FieldValue.vector().
 * The embedding field is typed as number[] in @rebecca/types for portability, but
 * the actual stored value may be a VectorValue on read. skipLibCheck handles this.
 */
export const ragMemoryConverter: FirestoreDataConverter<RagMemory> = {
  toFirestore(memory: RagMemory): DocumentData {
    // embedding must be set by the caller using FieldValue.vector() AFTER converter.
    // We pass it through and let Firestore accept whatever value is provided.
    return { ...memory };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): RagMemory {
    const data = snapshot.data();
    return {
      userId: data['userId'],
      text: data['text'],
      embedding: data['embedding'] as number[],
      timestamp: data['timestamp'],
    };
  },
};

/**
 * Converter for the `images` collection.
 * Translates Firestore Timestamp `lastUsedAt` ↔ ISO string.
 */
export const imageDocConverter: FirestoreDataConverter<ImageDoc> = {
  toFirestore(image: ImageDoc): DocumentData {
    const data: DocumentData = { ...image };
    if (image.lastUsedAt !== undefined) {
      if (image.lastUsedAt) {
        const parsedDate = new Date(image.lastUsedAt);
        data['lastUsedAt'] = !isNaN(parsedDate.getTime())
          ? Timestamp.fromDate(parsedDate)
          : null;
      } else {
        data['lastUsedAt'] = null;
      }
    }
    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): ImageDoc {
    const data = snapshot.data();
    return {
      url: data['url'],
      filename: data['filename'],
      caption: data['caption'],
      embedding: data['embedding'] as number[],
      lastUsedAt: toIsoString(data['lastUsedAt']),
      useCount: data['useCount'] ?? 0,
      status: data['status'],
      createdAt: toIsoString(data['createdAt']) ?? undefined,
    };
  },
};

/**
 * Converter for the `processed_followers` collection.
 */
export const processedFollowerConverter: FirestoreDataConverter<ProcessedFollower> = {
  toFirestore(follower: ProcessedFollower): DocumentData {
    return { ...follower };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): ProcessedFollower {
    const data = snapshot.data();
    return {
      userId: data['userId'],
      timestamp: data['timestamp'],
      listStatus: data['listStatus'] ?? 'ADDED',
    };
  },
};

/**
 * Converter for the `list_interaction_history` collection.
 * Translates Firestore Timestamp `lastInteractionAt` ↔ ISO string.
 */
export const listInteractionConverter: FirestoreDataConverter<ListInteraction> = {
  toFirestore(interaction: ListInteraction): DocumentData {
    return {
      ...interaction,
      lastInteractionAt: interaction.lastInteractionAt
        ? Timestamp.fromDate(new Date(interaction.lastInteractionAt))
        : null,
    };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): ListInteraction {
    const data = snapshot.data();
    return {
      userId: data['userId'],
      lastInteractionAt: toIsoString(data['lastInteractionAt']) ?? '',
    };
  },
};

const ADMIN_ROLES: readonly AdminRole[] = ['ADMIN'];
const ADMIN_USER_STATUSES: readonly AdminUserStatus[] = ['ACTIVE', 'REVOKED'];

/**
 * Validated converter for the `admin_users` RBAC authorization collection.
 * Rejects malformed or missing role/status/email/createdAt fields fail-fast.
 */
export const adminUserConverter: FirestoreDataConverter<AdminUser> = {
  toFirestore(admin: AdminUser): DocumentData {
    return {
      ...(admin.uid !== undefined ? { uid: admin.uid } : {}),
      email: admin.email,
      role: admin.role,
      status: admin.status,
      createdAt: toRequiredFirestoreTimestamp(admin.createdAt, 'createdAt'),
    };
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): AdminUser {
    const data = snapshot.data();
    const id = snapshot.id;
    const uid = toOptionalString(data['uid'], COLLECTIONS.ADMIN_USERS, id, 'uid');
    return {
      uid: uid ?? id,
      email: toRequiredString(data['email'], COLLECTIONS.ADMIN_USERS, id, 'email'),
      role: toRequiredEnum(data['role'], ADMIN_ROLES, COLLECTIONS.ADMIN_USERS, id, 'role'),
      status: toRequiredEnum(
        data['status'],
        ADMIN_USER_STATUSES,
        COLLECTIONS.ADMIN_USERS,
        id,
        'status',
      ),
      createdAt: toRequiredLoungeIso(data['createdAt'], COLLECTIONS.ADMIN_USERS, id, 'createdAt'),
    };
  },
};

export const rateLimitConverter = makePassThroughConverter<RateLimitDoc>();
export const personaConverter = makePassThroughConverter<PersonaDoc>();
export const xApiStateConverter = makePassThroughConverter<XApiStateDoc>();

/**
 * Converter for the `campaigns` collection.
 */
export const campaignDocConverter: FirestoreDataConverter<CampaignDoc> = {
  toFirestore(campaign: CampaignDoc): DocumentData {
    const data: DocumentData = {};
    if (campaign.title !== undefined) {
      data['title'] = campaign.title;
    }
    if (campaign.status !== undefined) {
      data['status'] = campaign.status;
    }
    if (campaign.isPaused !== undefined) {
      data['isPaused'] = Boolean(campaign.isPaused);
    }
    if (campaign.startDate !== undefined) {
      data['startDate'] = campaign.startDate;
    }
    if (campaign.endDate !== undefined) {
      data['endDate'] = campaign.endDate;
    }
    if (campaign.dailySlotTimes !== undefined) {
      data['dailySlotTimes'] = Array.isArray(campaign.dailySlotTimes) ? campaign.dailySlotTimes : [];
    }
    if (campaign.masterContext !== undefined) {
      data['masterContext'] = campaign.masterContext ?? '';
    }
    if (campaign.replyContextSummary !== undefined) {
      data['replyContextSummary'] = campaign.replyContextSummary ?? '';
    }
    if (campaign.slots !== undefined) {
      data['slots'] = Array.isArray(campaign.slots)
        ? campaign.slots.map((slot: CampaignSlot) => ({
            slotId: slot.slotId,
            dayNumber: slot.dayNumber,
            timePeriod: slot.timePeriod,
            scheduledTime: slot.scheduledTime,
            theme: slot.theme,
            mediaUrl: slot.mediaUrl ?? null,
            captionPromptHint: slot.captionPromptHint ?? null,
            fixedTextOverride: slot.fixedTextOverride ?? null,
            isFixedText: Boolean(slot.isFixedText),
            status: slot.status,
            postedTweetId: slot.postedTweetId ?? null,
            postedAt: slot.postedAt ?? null,
            errorReason: slot.errorReason ?? null,
          }))
        : [];
    }
    if (campaign.totalSlotsCount !== undefined) {
      data['totalSlotsCount'] = Number(campaign.totalSlotsCount ?? 0);
    }
    if (campaign.completedSlotsCount !== undefined) {
      data['completedSlotsCount'] = Number(campaign.completedSlotsCount ?? 0);
    }
    if (campaign.isAnnualRecurring !== undefined) {
      data['isAnnualRecurring'] = Boolean(campaign.isAnnualRecurring);
    }
    if (campaign.updatedAt !== undefined) {
      data['updatedAt'] = campaign.updatedAt;
    }
    if (campaign.createdAt !== undefined) {
      data['createdAt'] = campaign.createdAt;
    }
    if (campaign.description !== undefined) {
      data['description'] = campaign.description;
    }
    if (campaign.hashtag !== undefined) {
      data['hashtag'] = campaign.hashtag;
    }
    if (campaign.recurringApprovedYear !== undefined) {
      data['recurringApprovedYear'] = campaign.recurringApprovedYear;
    }

    return data;
  },
  fromFirestore(snapshot: QueryDocumentSnapshot): CampaignDoc {
    const data = snapshot.data();

    // Enforce mandatory document fields - fail fast on schema corruption rather than masking
    if (
      typeof data['title'] !== 'string' ||
      typeof data['startDate'] !== 'string' ||
      typeof data['endDate'] !== 'string' ||
      typeof data['status'] !== 'string'
    ) {
      throw new Error(
        `Corrupted Campaign document [${snapshot.id}]: missing required root fields (title, startDate, endDate, status).`,
      );
    }

    const rawSlots = data['slots'];
    if (!Array.isArray(rawSlots)) {
      throw new Error(`Corrupted Campaign document [${snapshot.id}]: slots must be an array.`);
    }

    const slots: CampaignSlot[] = rawSlots.map((s, index): CampaignSlot => {
      if (
        !s ||
        typeof s['slotId'] !== 'string' ||
        typeof s['dayNumber'] !== 'number' ||
        typeof s['timePeriod'] !== 'string' ||
        typeof s['scheduledTime'] !== 'string' ||
        typeof s['theme'] !== 'string' ||
        typeof s['status'] !== 'string'
      ) {
        throw new Error(
          `Corrupted CampaignSlot at index ${index} in document [${snapshot.id}]: missing required slot fields (slotId, dayNumber, timePeriod, scheduledTime, theme, status).`,
        );
      }

      return {
        slotId: s['slotId'],
        dayNumber: s['dayNumber'],
        timePeriod: s['timePeriod'] as SlotTimePeriod,
        scheduledTime: s['scheduledTime'],
        theme: s['theme'],
        mediaUrl: typeof s['mediaUrl'] === 'string' ? s['mediaUrl'] : undefined,
        captionPromptHint: typeof s['captionPromptHint'] === 'string' ? s['captionPromptHint'] : undefined,
        fixedTextOverride: typeof s['fixedTextOverride'] === 'string' ? s['fixedTextOverride'] : undefined,
        isFixedText: Boolean(s['isFixedText']),
        status: s['status'] as CampaignSlotStatus,
        postedTweetId: typeof s['postedTweetId'] === 'string' ? s['postedTweetId'] : undefined,
        postedAt:
          toIsoString(s['postedAt'] as Timestamp | Date | string | null | undefined) ??
          (typeof s['postedAt'] === 'string' ? s['postedAt'] : undefined),
        errorReason: typeof s['errorReason'] === 'string' ? s['errorReason'] : undefined,
      };
    });

    const createdAtIso = toIsoString(data['createdAt']);
    const updatedAtIso = toIsoString(data['updatedAt']);

    return {
      id: snapshot.id,
      title: data['title'],
      description: typeof data['description'] === 'string' ? data['description'] : undefined,
      status: data['status'] as CampaignStatus,
      isPaused: Boolean(data['isPaused']),
      startDate: data['startDate'],
      endDate: data['endDate'],
      dailySlotTimes: Array.isArray(data['dailySlotTimes']) ? (data['dailySlotTimes'] as string[]) : [],
      masterContext: typeof data['masterContext'] === 'string' ? data['masterContext'] : '',
      replyContextSummary: typeof data['replyContextSummary'] === 'string' ? data['replyContextSummary'] : '',
      hashtag: typeof data['hashtag'] === 'string' ? data['hashtag'] : undefined,
      slots,
      totalSlotsCount: typeof data['totalSlotsCount'] === 'number' ? data['totalSlotsCount'] : slots.length,
      completedSlotsCount:
        typeof data['completedSlotsCount'] === 'number'
          ? data['completedSlotsCount']
          : slots.filter((s) => s.status === 'posted').length,
      isAnnualRecurring: Boolean(data['isAnnualRecurring']),
      recurringApprovedYear:
        data['recurringApprovedYear'] != null ? Number(data['recurringApprovedYear']) : undefined,
      createdAt: createdAtIso ?? (typeof data['createdAt'] === 'string' ? data['createdAt'] : new Date().toISOString()),
      updatedAt: updatedAtIso ?? (typeof data['updatedAt'] === 'string' ? data['updatedAt'] : new Date().toISOString()),
    };
  },
};
