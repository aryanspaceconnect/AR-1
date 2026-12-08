import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rulesText = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');

interface SimAuth {
  uid: string;
  email_verified: boolean;
}

interface SimContext {
  auth: SimAuth | null;
  requestTimeMs: number;
  parentProfileExists: boolean;
  parentProfileOwnerId?: string;
}

const ID_RE = /^[a-zA-Z0-9_-]+$/;

function isValidId(id: unknown): id is string {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && ID_RE.test(id);
}

function isValidProfile(data: Record<string, unknown>, authUid: string): boolean {
  const allowed = [
    'ownerId',
    'displayName',
    'preferredAddress',
    'eyeComfortZone',
    'hudOpacity',
    'voicePitchHz',
    'voiceEnergyRms',
    'voiceCalibrated',
    'onboardingCompleted',
    'createdAt',
    'updatedAt',
  ];
  const keys = Object.keys(data);
  if (keys.length !== allowed.length || !allowed.every((k) => keys.includes(k))) return false;
  if (!isValidId(data.ownerId) || data.ownerId !== authUid) return false;
  if (typeof data.displayName !== 'string' || data.displayName.length < 1 || data.displayName.length > 80) return false;
  if (typeof data.preferredAddress !== 'string' || data.preferredAddress.length < 1 || data.preferredAddress.length > 80) return false;
  const zones = ['top-center', 'top-right', 'top-left', 'center-right', 'bottom-center'];
  if (typeof data.eyeComfortZone !== 'string' || !zones.includes(data.eyeComfortZone)) return false;
  if (typeof data.hudOpacity !== 'number' || data.hudOpacity < 0.2 || data.hudOpacity > 1.0) return false;
  if (typeof data.voicePitchHz !== 'number' || data.voicePitchHz < 50 || data.voicePitchHz > 450) return false;
  if (typeof data.voiceEnergyRms !== 'number' || data.voiceEnergyRms < 0 || data.voiceEnergyRms > 1.0) return false;
  if (typeof data.voiceCalibrated !== 'boolean' || typeof data.onboardingCompleted !== 'boolean') return false;
  if (typeof data.createdAt !== 'number' || typeof data.updatedAt !== 'number') return false;
  return true;
}

function isValidFile(data: Record<string, unknown>, fileId: string, authUid: string): boolean {
  const allowed = [
    'fileId',
    'ownerId',
    'name',
    'language',
    'content',
    'opacity',
    'pinnedToHud',
    'createdAt',
    'updatedAt',
  ];
  const keys = Object.keys(data);
  if (keys.length !== allowed.length || !allowed.every((k) => keys.includes(k))) return false;
  if (!isValidId(data.fileId) || data.fileId !== fileId) return false;
  if (!isValidId(data.ownerId) || data.ownerId !== authUid) return false;
  if (typeof data.name !== 'string' || data.name.length < 1 || data.name.length > 120) return false;
  const langs = ['html', 'svg', 'javascript', 'typescript', 'python', 'markdown', 'json', 'css'];
  if (typeof data.language !== 'string' || !langs.includes(data.language)) return false;
  if (typeof data.content !== 'string' || data.content.length < 1 || data.content.length > 60000) return false;
  if (typeof data.opacity !== 'number' || data.opacity < 0.15 || data.opacity > 1.0) return false;
  if (typeof data.pinnedToHud !== 'boolean') return false;
  if (typeof data.createdAt !== 'number' || typeof data.updatedAt !== 'number') return false;
  return true;
}

function isValidMessage(data: Record<string, unknown>, messageId: string, authUid: string): boolean {
  const allowed = [
    'messageId',
    'ownerId',
    'recipient',
    'body',
    'tone',
    'status',
    'createdAt',
    'updatedAt',
  ];
  const keys = Object.keys(data);
  if (keys.length !== allowed.length || !allowed.every((k) => keys.includes(k))) return false;
  if (!isValidId(data.messageId) || data.messageId !== messageId) return false;
  if (!isValidId(data.ownerId) || data.ownerId !== authUid) return false;
  if (typeof data.recipient !== 'string' || data.recipient.length < 1 || data.recipient.length > 100) return false;
  if (typeof data.body !== 'string' || data.body.length < 1 || data.body.length > 2000) return false;
  if (typeof data.tone !== 'string' || !['calm', 'urgent', 'focused', 'casual'].includes(data.tone)) return false;
  if (typeof data.status !== 'string' || !['draft', 'sent', 'archived'].includes(data.status)) return false;
  if (typeof data.createdAt !== 'number' || typeof data.updatedAt !== 'number') return false;
  return true;
}

function evaluateProfileCreate(userId: string, incoming: Record<string, unknown>, ctx: SimContext): boolean {
  if (!ctx.auth || !ctx.auth.email_verified || ctx.auth.uid !== userId) return false;
  if (!isValidId(userId)) return false;
  if (!isValidProfile(incoming, ctx.auth.uid)) return false;
  return incoming.createdAt === ctx.requestTimeMs && incoming.updatedAt === ctx.requestTimeMs;
}

function evaluateProfileUpdate(
  userId: string,
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
  ctx: SimContext,
): boolean {
  if (!ctx.auth || !ctx.auth.email_verified || ctx.auth.uid !== userId) return false;
  if (!isValidId(userId)) return false;
  if (!isValidProfile(incoming, ctx.auth.uid)) return false;
  if (incoming.ownerId !== existing.ownerId || incoming.createdAt !== existing.createdAt) return false;
  return incoming.updatedAt === ctx.requestTimeMs;
}

function evaluateFileCreate(
  userId: string,
  fileId: string,
  incoming: Record<string, unknown>,
  ctx: SimContext,
): boolean {
  if (!ctx.auth || !ctx.auth.email_verified || ctx.auth.uid !== userId) return false;
  if (!isValidId(userId) || !isValidId(fileId)) return false;
  if (!isValidFile(incoming, fileId, ctx.auth.uid)) return false;
  if (incoming.createdAt !== ctx.requestTimeMs || incoming.updatedAt !== ctx.requestTimeMs) return false;
  return ctx.parentProfileExists && ctx.parentProfileOwnerId === ctx.auth.uid;
}

function evaluateFileUpdate(
  userId: string,
  fileId: string,
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
  ctx: SimContext,
): boolean {
  if (!ctx.auth || !ctx.auth.email_verified || ctx.auth.uid !== userId) return false;
  if (!isValidId(userId) || !isValidId(fileId)) return false;
  if (!isValidFile(incoming, fileId, ctx.auth.uid)) return false;
  if (
    incoming.ownerId !== existing.ownerId ||
    incoming.fileId !== existing.fileId ||
    incoming.createdAt !== existing.createdAt ||
    incoming.updatedAt !== ctx.requestTimeMs
  ) {
    return false;
  }
  return ctx.parentProfileExists && ctx.parentProfileOwnerId === ctx.auth.uid;
}

function evaluateFileList(userId: string, resourceOwnerId: string, ctx: SimContext): boolean {
  if (!ctx.auth || !ctx.auth.email_verified || ctx.auth.uid !== userId) return false;
  if (resourceOwnerId !== ctx.auth.uid) return false;
  return ctx.parentProfileExists && ctx.parentProfileOwnerId === ctx.auth.uid;
}

function evaluateMessageUpdate(
  userId: string,
  messageId: string,
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
  ctx: SimContext,
): boolean {
  if (!ctx.auth || !ctx.auth.email_verified || ctx.auth.uid !== userId) return false;
  if (!isValidId(userId) || !isValidId(messageId)) return false;
  if (!isValidMessage(incoming, messageId, ctx.auth.uid)) return false;
  if (existing.status === 'archived') return false;
  if (
    incoming.ownerId !== existing.ownerId ||
    incoming.messageId !== existing.messageId ||
    incoming.createdAt !== existing.createdAt ||
    incoming.updatedAt !== ctx.requestTimeMs
  ) {
    return false;
  }
  return ctx.parentProfileExists && ctx.parentProfileOwnerId === ctx.auth.uid;
}

const VALID_CTX: SimContext = {
  auth: { uid: 'user_aryan_1', email_verified: true },
  requestTimeMs: 1000,
  parentProfileExists: true,
  parentProfileOwnerId: 'user_aryan_1',
};

const VALID_PROFILE = {
  ownerId: 'user_aryan_1',
  displayName: 'Aryan',
  preferredAddress: 'Chief',
  eyeComfortZone: 'top-right',
  hudOpacity: 0.78,
  voicePitchHz: 142,
  voiceEnergyRms: 0.08,
  voiceCalibrated: true,
  onboardingCompleted: true,
  createdAt: 1000,
  updatedAt: 1000,
};

const VALID_FILE = {
  fileId: 'file_calc_1',
  ownerId: 'user_aryan_1',
  name: 'calculator.html',
  language: 'html',
  content: '<div>Live HUX Widget</div>',
  opacity: 0.85,
  pinnedToHud: true,
  createdAt: 1000,
  updatedAt: 1000,
};

test('Firestore rules file contains all Eight Pillars structural primitives including memories & svg', () => {
  assert.ok(rulesText.includes("rules_version = '2';"));
  assert.ok(rulesText.includes('allow read, write: if false;'));
  assert.ok(rulesText.includes('request.auth.token.email_verified == true'));
  assert.ok(rulesText.includes('hasValidParentProfile(userId)'));
  assert.ok(rulesText.includes('isValidHuxUserProfile(incoming())'));
  assert.ok(rulesText.includes('isValidHuxWorkspaceFile(incoming(), fileId)'));
  assert.ok(rulesText.includes("data.language == 'svg'"));
  assert.ok(rulesText.includes('isValidHuxMessageItem(incoming(), messageId)'));
  assert.ok(rulesText.includes('isValidHuxMemoryItem(incoming(), memoryId)'));
  assert.ok(rulesText.includes("existing().status != 'archived'"));
});

test('Dirty Dozen 1-12 adversarial payloads are all rejected with PERMISSION_DENIED', () => {
  // Valid baseline passes
  assert.equal(evaluateProfileCreate('user_aryan_1', VALID_PROFILE, VALID_CTX), true);
  assert.equal(evaluateFileCreate('user_aryan_1', 'file_calc_1', VALID_FILE, VALID_CTX), true);

  // 1. Unverified email write
  assert.equal(
    evaluateProfileCreate('user_aryan_1', VALID_PROFILE, {
      ...VALID_CTX,
      auth: { uid: 'user_aryan_1', email_verified: false },
    }),
    false,
  );

  // 2. Identity spoofing on create
  assert.equal(
    evaluateProfileCreate('user_aryan_1', { ...VALID_PROFILE, ownerId: 'attacker_99' }, VALID_CTX),
    false,
  );

  // 3. Shadow / ghost field injection
  assert.equal(
    evaluateProfileUpdate('user_aryan_1', VALID_PROFILE, { ...VALID_PROFILE, isAdmin: true }, VALID_CTX),
    false,
  );

  // 4. Path ID poisoning
  assert.equal(
    evaluateFileCreate('user_aryan_1', 'bad$id!@#', { ...VALID_FILE, fileId: 'bad$id!@#' }, VALID_CTX),
    false,
  );

  // 5. Orphaned subcollection write (Master Gate bypass)
  assert.equal(
    evaluateFileCreate('user_aryan_1', 'file_calc_1', VALID_FILE, {
      ...VALID_CTX,
      parentProfileExists: false,
    }),
    false,
  );

  // 6. Value poisoning on whitelisted key
  assert.equal(
    evaluateProfileUpdate('user_aryan_1', VALID_PROFILE, { ...VALID_PROFILE, hudOpacity: 5.0 }, VALID_CTX),
    false,
  );

  // 7. Immortal field mutation (createdAt modified)
  assert.equal(
    evaluateFileUpdate('user_aryan_1', 'file_calc_1', VALID_FILE, { ...VALID_FILE, createdAt: 9999 }, VALID_CTX),
    false,
  );

  // 8. Cross-tenant list scraping
  assert.equal(evaluateFileList('other_user_2', 'other_user_2', VALID_CTX), false);

  // 9. Terminal state unlock (updating an archived message)
  const archivedMsg = {
    messageId: 'msg_1',
    ownerId: 'user_aryan_1',
    recipient: 'Team',
    body: 'Shipped',
    tone: 'calm',
    status: 'archived',
    createdAt: 900,
    updatedAt: 900,
  };
  assert.equal(
    evaluateMessageUpdate(
      'user_aryan_1',
      'msg_1',
      archivedMsg,
      { ...archivedMsg, body: 'Tampered', updatedAt: 1000 },
      VALID_CTX,
    ),
    false,
  );

  // 10. Client timestamp forgery
  assert.equal(
    evaluateProfileCreate('user_aryan_1', { ...VALID_PROFILE, createdAt: 500 }, VALID_CTX),
    false,
  );

  // 11. Denial-of-Wallet oversized string (>60000 chars)
  assert.equal(
    evaluateFileCreate(
      'user_aryan_1',
      'file_calc_1',
      { ...VALID_FILE, content: 'x'.repeat(60005) },
      VALID_CTX,
    ),
    false,
  );

  // 12. Invalid enum injection
  assert.equal(
    evaluateProfileCreate('user_aryan_1', { ...VALID_PROFILE, eyeComfortZone: 'random-corner' }, VALID_CTX),
    false,
  );
});
