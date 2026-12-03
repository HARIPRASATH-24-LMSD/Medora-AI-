# MEDORA AI — Firestore Security Specification

## 1. Data Invariants
1. **PII Isolation**: `/users/{userId}` contains `email` and `phone`. Only `request.auth.uid == userId` may read or write that document. No blanket `list` is allowed on `/users`.
2. **Master Gate RBAC**: All care records live under `/elders/{elderId}/...`. Access requires either `request.auth.uid == elderId` OR an active `/familyLinks/{elderId}_{request.auth.uid}` document with `status == 'active'`. Revoking a `familyLink` immediately revokes all subcollection access.
3. **Invite Code Integrity**:
   - Only an existing elder workspace owner can create or list `/invites/{inviteCode}` for their own `elderId`.
   - Invite redemption is atomic via `writeBatch`: updating `/invites/{inviteCode}` (`active -> used`) MUST occur in the same batch as creating `/familyLinks/{elderId}_{familyUid}` (`existsAfter` + `getAfter`), preventing orphaned or replayed invite codes.
   - Expired (`expiresAt <= request.time`), already used (`status != 'active'`), or self-linking (`elderId == request.auth.uid`) redemptions are rejected.
4. **Immutable Ownership & Timestamps**: `elderId`, `createdAt`, `createdBy`/`recordedBy`/`senderUid`/`authorUid` cannot be forged or mutated on update. All `createdAt` and `updatedAt` timestamps must equal `request.time`.
5. **Terminal State Locking**: Once an `InviteCode` reaches `'used'` or `'revoked'`, an `EmergencyAlert` reaches `'resolved'`, an `AgentApproval` reaches `'rejected'` or `'executed'`, or a `CaregiverTask` reaches `'completed'`, no further updates are allowed.
6. **Immutable Audit Trail**: `/elders/{elderId}/auditLogs/{logId}` is append-only (`allow update: if false; allow delete: if false;`), enforcing `actorUid == request.auth.uid` and `createdAt == request.time`.
7. **Strict Payload Boundaries**: Every entity enforces `keys().hasAll(...)` and `keys().hasOnly(...)` on create, `affectedKeys().hasOnly(...)` per action on update, `isValidId(...)` on document IDs, and bounded `.size()` checks on all strings and lists.

## 2. The "Dirty Dozen" Attack Payloads (All Expected: PERMISSION_DENIED)
1. **PII Scrape**: Signed-in user A tries to `get` or `list` `/users/userB`.
2. **Shadow Ghost Field**: User injects `{ ..., "isAdmin": true }` into `/users/{uid}` or `/elders/{uid}/medicines/{id}`.
3. **Spoofed Owner on Create**: User A tries to create `/elders/userB/medicines/med1` with `elderId: "userB"` without an active `familyLink`.
4. **Unverified Email Write**: Signed-in user with `email_verified: false` attempts to create a medicine or redeem an invite.
5. **Self-Invite Link**: Elder A attempts to redeem their own invite code to create `/familyLinks/{A}_{A}`.
6. **Orphaned Family Link**: Attacker tries to create `/familyLinks/{elder}_{attacker}` without atomically marking a valid active `/invites/{code}` as `'used'` in the same batch.
7. **Expired or Replay Invite**: Attacker tries to redeem an invite whose `status == 'used'` or `expiresAt <= request.time`.
8. **Fake Timestamp**: Client submits `createdAt: "2020-01-01T00:00:00Z"` instead of `serverTimestamp()` (`request.time`).
9. **ID Poisoning**: Client writes document with 500-character ID or invalid characters (`/elders/{uid}/medicines/../../evil`).
10. **List Query Bypass**: Unlinked user or missing `where('elderId', '==', elderId)` attempts to `list` `/elders/{elderId}/healthRecords` or `/elders/{elderId}/agentTasks`.
11. **Terminal State Reopen**: User attempts to update a `'resolved'` `EmergencyAlert`, an `'executed'` `AgentApproval`, or a `'completed'` `CaregiverTask`.
12. **Audit Log Tampering / Unbounded Array DoS**: Client attempts to update/delete an `auditLog` or sends a 50-item `toolCallSummaries` array in `AgentTask`.
