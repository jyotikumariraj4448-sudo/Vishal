# Security Specification for Zoya AI Voice Assistant

## 1. Data Invariants
- A `User` profile must have a `displayName` and `createdAt`.
- A `Message` must belong to a `userId` that matches the authenticated user.
- Messages are immutable once created (no updates or deletes by standard users).
- Users can only read messages where `userId` matches their own UID.

## 2. The "Dirty Dozen" Payloads
1. **Identity Spoofing**: Attempt to create a user profile for someone else.
2. **Ghost Field Injection**: Add `isAdmin: true` to a user profile.
3. **Orphaned Message**: Create a message with a non-existent `userId`.
4. **Message Hijack**: Read messages belonging to another user.
5. **Timestamp Tampering**: Set a future `createdAt` date.
6. **Large Message Attack**: Send a message text > 10KB.
7. **Invalid Sender**: Set sender to "robot" instead of "user" or "zoya".
8. **User Profile Update**: Change `createdAt` on an existing profile.
9. **Message Deletion**: Try to delete historical context.
10. **ID Poisoning**: Use a 2KB string as a `messageId`.
11. **Unverified Write**: Write to the database without a verified email.
12. **Blanket Read**: Attempt to list all users.

## 3. Test Scenarios (Summary)
- `get(/users/other-uid)` -> `PERMISSION_DENIED`
- `list(/chat_history).where('userId', '==', 'my-uid')` -> `ALLOW`
- `create(/chat_history/msg1, {userId: 'other-uid', ...})` -> `PERMISSION_DENIED`
- `update(/users/my-uid, {createdAt: 'new-date'})` -> `PERMISSION_DENIED`
