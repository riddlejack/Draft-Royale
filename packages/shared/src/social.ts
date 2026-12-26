import type { ArenaCollection, ArenaSessionResponse, ArenaSettings } from "./arena.js";

export type SocialInviteStatus = "pending" | "accepted" | "declined" | "canceled" | "expired";
export type SocialInviteDirection = "incoming" | "outgoing";

export interface SocialProfile {
  id: string;
  displayName: string;
  createdAt: number;
  /** Whether this profile's owner has said they are 13 or older. The date they gave is never sent or kept. */
  ageOk: boolean;
}

export interface SocialCredential {
  profileId: string;
  token: string;
}

/** `drafting` is in a draft right now; `away` has the site open behind something else. */
export type SocialPresence = "online" | "drafting" | "away" | "offline";

export interface SocialFriend {
  id: string;
  displayName: string;
  since: number;
  presence: SocialPresence;
  /** When a friend who is offline was last here. Null when that is not known. */
  seenAt: number | null;
}

export interface SocialInvite {
  id: string;
  direction: SocialInviteDirection;
  status: SocialInviteStatus;
  friend: Pick<SocialProfile, "id" | "displayName">;
  settings: ArenaSettings;
  createdAt: number;
  expiresAt: number;
  respondedAt: number | null;
  roomId?: string;
}

export interface SocialState {
  profile: SocialProfile;
  friends: SocialFriend[];
  incomingInvites: SocialInvite[];
  outgoingInvites: SocialInvite[];
  serverNow: number;
}

export interface SocialFriendLink {
  token: string;
  path: string;
  expiresAt: number;
}

export interface SocialProfileResponse {
  credential: SocialCredential;
  state: SocialState;
}

export interface SocialStateResponse {
  state: SocialState;
}

export interface SocialFriendLinkResponse {
  friendLink: SocialFriendLink;
}

export interface SocialFriendResponse {
  friend: SocialFriend;
  state: SocialState;
}

export interface SocialInviteResponse {
  invite: SocialInvite;
  state: SocialState;
}

export interface SocialInviteSessionResponse extends SocialInviteResponse {
  session: ArenaSessionResponse;
}

export interface SocialSessionResponse {
  invite: SocialInvite;
  session: ArenaSessionResponse;
}

export interface CreateSocialProfileInput {
  displayName: string;
  /** Browser-generated 32-byte base64url credential. Reusing it safely resumes a lost create response. */
  credentialToken?: string;
  /** The visitor answered the age question and is 13 or older. New profiles are refused without it. */
  ageOk?: boolean;
}

export interface UpdateSocialProfileInput {
  displayName: string;
  commandId: string;
}

export interface CreateFriendLinkInput {
  commandId: string;
}

export interface AcceptFriendLinkInput {
  token: string;
  commandId: string;
}

export interface CreateSocialInviteInput {
  friendId: string;
  settings: ArenaSettings;
  collection?: ArenaCollection;
  commandId: string;
}

export interface RespondSocialInviteInput {
  collection?: ArenaCollection;
  commandId: string;
}

export interface SocialCommandInput {
  commandId: string;
}
