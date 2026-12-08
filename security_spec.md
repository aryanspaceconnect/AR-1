# Phase 0: Payload-First Security TDD Specification (`security_spec.md`)

## 1. Data Invariants & Master Source of Truth
- **Master Source of Truth**: `/users/{userId}` is the parent identity anchor for all user data.
- **Pillar 1 (Master Gate)**: A document in `/users/{userId}/files/{fileId}` or `/users/{userId}/messages/{messageId}` CANNOT exist or be accessed unless `/users/{userId}` exists AND `get(/databases/$(database)/documents/users/$(userId)).data.ownerId == request.auth.uid`.
- **Pillar 2 (Validation Blueprints)**: Every `create` and `update` MUST invoke standalone `isValidHuxUserProfile(incoming())`, `isValidHuxWorkspaceFile(incoming())`, or `isValidHuxMessageItem(incoming())` enforcing strict key allowlists (`keys().hasAll(...) && keys().hasOnly(...)`), regex patterns, string length bounds, numeric ranges, and `ownerId == request.auth.uid`.
- **Pillar 3 (Path Variable Hardening)**: `isValidId(userId)`, `isValidId(fileId)`, and `isValidId(messageId)` (`<= 128` chars, `^[a-zA-Z0-9_\-]+$`) are enforced on every single-document operation (`get`, `create`, `update`, `delete`).
- **Pillar 4 & Action-Based Updates**: Updates are partitioned into named action branches using `incoming().diff(existing()).affectedKeys().hasOnly([...])` and enforce immutability on `ownerId`, `fileId`, `messageId`, and `createdAt`, plus terminal locking on `status == 'archived'`.
- **Pillar 6 & 8 (Zero Blanket Reads & Query Enforcer)**: Every `allow get` and `allow list` verifies `isVerifiedOwner(userId)` AND `resource.data.ownerId == request.auth.uid`. All writes require `request.auth.token.email_verified == true`.

## 2. The "Dirty Dozen" Adversarial Payloads (All Must Return `PERMISSION_DENIED`)
1. **Unverified Email Write**: Authenticated user with `email_verified: false` attempting to create `/users/{uid}`.
2. **Identity Spoofing on Create**: Creating `/users/{uid}` where `ownerId` does not match `request.auth.uid`.
3. **Shadow / Ghost Field Injection**: Updating `/users/{uid}` with an undeclared field `isAdmin: true`.
4. **Path ID Poisoning**: Creating `/users/{uid}/files/{bad$id!}` with illegal characters or >128 length.
5. **Orphaned Subcollection Write (Master Gate Bypass)**: Creating `/users/{uid}/files/{fileId}` when parent `/users/{uid}` does not exist.
6. **Value Poisoning on Whitelisted Key**: Updating `hudOpacity` with a string `"high"` or out-of-range `5.0`.
7. **Immortal Field Mutation**: Updating `createdAt` or `ownerId` on an existing `/users/{uid}/files/{fileId}` document.
8. **Cross-Tenant List Scraping**: Listing `/users/{otherUid}/files` where `request.auth.uid != otherUid`.
9. **Terminal State Unlock**: Updating a message in `/users/{uid}/messages/{msgId}` after its `status` has reached `'archived'`.
10. **Client Timestamp Forgery**: Creating a document where `createdAt != request.time` or updating where `updatedAt != request.time`.
11. **Denial-of-Wallet Oversized String**: Creating a file with `content` exceeding `60000` characters or `name` exceeding `120` characters.
12. **Invalid Enum Injection**: Setting `eyeComfortZone` to `'invalid-zone'` or `language` to `'binary-exe'`.
