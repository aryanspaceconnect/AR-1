import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
} from './firebaseClient.ts';

export type EyeComfortZone =
  | 'top-center'
  | 'top-right'
  | 'top-left'
  | 'center-right'
  | 'bottom-center';

export type HuxFileLanguage =
  | 'html'
  | 'svg'
  | 'javascript'
  | 'typescript'
  | 'python'
  | 'markdown'
  | 'json'
  | 'css';

export type HuxWorkspaceLanguage = HuxFileLanguage;

export type HuxToneLabel = 'calm' | 'urgent' | 'focused' | 'casual';
export type HuxMemoryCategory = 'scan' | 'fact' | 'preference' | 'note';

export interface HuxUserProfileData {
  ownerId: string;
  displayName: string;
  preferredAddress: string;
  eyeComfortZone: EyeComfortZone;
  hudOpacity: number;
  voicePitchHz: number;
  voiceEnergyRms: number;
  voiceCalibrated: boolean;
  onboardingCompleted: boolean;
  updatedAtMs: number;
}

export interface HuxWorkspaceFileData {
  fileId: string;
  ownerId: string;
  name: string;
  language: HuxFileLanguage;
  content: string;
  opacity: number;
  pinnedToHud: boolean;
  updatedAtMs: number;
}

export interface HuxMessageItemData {
  messageId: string;
  ownerId: string;
  recipient: string;
  body: string;
  tone: HuxToneLabel;
  status: 'draft' | 'sent' | 'archived';
  updatedAtMs: number;
}

export interface HuxMemoryItemData {
  memoryId: string;
  ownerId: string;
  subject: string;
  summary: string;
  category: HuxMemoryCategory;
  updatedAtMs: number;
}

// Verbatim blueprint constraints from firebase-blueprint.json
const ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const VALID_ZONES = new Set<EyeComfortZone>([
  'top-center',
  'top-right',
  'top-left',
  'center-right',
  'bottom-center',
]);
const VALID_LANGUAGES = new Set<HuxFileLanguage>([
  'html',
  'svg',
  'javascript',
  'typescript',
  'python',
  'markdown',
  'json',
  'css',
]);
const VALID_TONES = new Set<HuxToneLabel>(['calm', 'urgent', 'focused', 'casual']);
const VALID_MEMORY_CATEGORIES = new Set<HuxMemoryCategory>(['scan', 'fact', 'preference', 'note']);

const LS_PROFILE_KEY = 'hux_profile_v1';
const LS_FILES_KEY = 'hux_files_v1';
const LS_MESSAGES_KEY = 'hux_messages_v1';
const LS_MEMORIES_KEY = 'hux_memories_v1';

function sanitizeId(raw: string, fallbackPrefix = 'item'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned && ID_REGEX.test(cleaned) ? cleaned : `${fallbackPrefix}_${Date.now()}`;
}

function clampNum(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

export function getDefaultHuxProfile(ownerId = 'local_wearer'): HuxUserProfileData {
  return {
    ownerId: sanitizeId(ownerId, 'user'),
    displayName: 'Wearer',
    preferredAddress: 'Chief',
    eyeComfortZone: 'top-right',
    hudOpacity: 0.84,
    voicePitchHz: 145,
    voiceEnergyRms: 0.06,
    voiceCalibrated: false,
    onboardingCompleted: false,
    updatedAtMs: Date.now(),
  };
}

export function loadLocalProfile(_defaultOwnerId = 'local_wearer'): HuxUserProfileData {
  if (typeof window === 'undefined') return getDefaultHuxProfile(_defaultOwnerId);
  try {
    const raw = window.localStorage.getItem(LS_PROFILE_KEY);
    if (!raw) return getDefaultHuxProfile(_defaultOwnerId);
    const parsed = JSON.parse(raw) as Partial<HuxUserProfileData>;
    const def = getDefaultHuxProfile(parsed.ownerId || 'local_wearer');
    return {
      ownerId: sanitizeId(parsed.ownerId || def.ownerId, 'user'),
      displayName: (parsed.displayName || def.displayName).trim().slice(0, 80) || 'Wearer',
      preferredAddress: (parsed.preferredAddress || def.preferredAddress).trim().slice(0, 80) || 'Chief',
      eyeComfortZone: VALID_ZONES.has(parsed.eyeComfortZone as EyeComfortZone)
        ? (parsed.eyeComfortZone as EyeComfortZone)
        : def.eyeComfortZone,
      hudOpacity: clampNum(Number(parsed.hudOpacity), 0.2, 1.0, def.hudOpacity),
      voicePitchHz: clampNum(Number(parsed.voicePitchHz), 50, 450, def.voicePitchHz),
      voiceEnergyRms: clampNum(Number(parsed.voiceEnergyRms), 0, 1.0, def.voiceEnergyRms),
      voiceCalibrated: Boolean(parsed.voiceCalibrated),
      onboardingCompleted: Boolean(parsed.onboardingCompleted),
      updatedAtMs: Number(parsed.updatedAtMs) || Date.now(),
    };
  } catch {
    return getDefaultHuxProfile();
  }
}

export function saveLocalProfile(profile: HuxUserProfileData): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LS_PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota
  }
}

export function loadLocalFiles(): HuxWorkspaceFileData[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LS_FILES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as HuxWorkspaceFileData[]).slice(0, 30) : [];
  } catch {
    return [];
  }
}

export function saveLocalFiles(files: HuxWorkspaceFileData[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LS_FILES_KEY, JSON.stringify(files.slice(0, 30)));
  } catch {
    // Ignore storage quota
  }
}

export function loadLocalMessages(): HuxMessageItemData[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LS_MESSAGES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as HuxMessageItemData[]).slice(0, 30) : [];
  } catch {
    return [];
  }
}

export function saveLocalMessages(messages: HuxMessageItemData[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LS_MESSAGES_KEY, JSON.stringify(messages.slice(0, 30)));
  } catch {
    // Ignore storage quota
  }
}

export async function syncProfileToFirestore(profile: HuxUserProfileData): Promise<void> {
  saveLocalProfile(profile);
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const uid = sanitizeId(user.uid, 'user');
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  const sanitized = {
    ownerId: uid,
    displayName: (profile.displayName || 'Wearer').trim().slice(0, 80) || 'Wearer',
    preferredAddress: (profile.preferredAddress || 'Chief').trim().slice(0, 80) || 'Chief',
    eyeComfortZone: VALID_ZONES.has(profile.eyeComfortZone) ? profile.eyeComfortZone : 'top-right',
    hudOpacity: clampNum(profile.hudOpacity, 0.2, 1.0, 0.84),
    voicePitchHz: clampNum(profile.voicePitchHz, 50, 450, 145),
    voiceEnergyRms: clampNum(profile.voiceEnergyRms, 0, 1.0, 0.06),
    voiceCalibrated: Boolean(profile.voiceCalibrated),
    onboardingCompleted: Boolean(profile.onboardingCompleted),
  };

  try {
    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      await setDoc(ref, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: sanitized.displayName,
        preferredAddress: sanitized.preferredAddress,
        eyeComfortZone: sanitized.eyeComfortZone,
        hudOpacity: sanitized.hudOpacity,
        voicePitchHz: sanitized.voicePitchHz,
        voiceEnergyRms: sanitized.voiceEnergyRms,
        voiceCalibrated: sanitized.voiceCalibrated,
        onboardingCompleted: sanitized.onboardingCompleted,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchUserWorkspaceFromFirestore(): Promise<{
  profile: HuxUserProfileData | null;
  files: HuxWorkspaceFileData[];
  messages: HuxMessageItemData[];
}> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    return {
      profile: loadLocalProfile(),
      files: loadLocalFiles(),
      messages: loadLocalMessages(),
    };
  }

  const uid = sanitizeId(user.uid, 'user');
  const profilePath = `users/${uid}`;
  let profile: HuxUserProfileData | null = null;

  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) {
      const d = snap.data();
      profile = {
        ownerId: uid,
        displayName: String(d.displayName || 'Wearer').slice(0, 80),
        preferredAddress: String(d.preferredAddress || 'Chief').slice(0, 80),
        eyeComfortZone: VALID_ZONES.has(d.eyeComfortZone as EyeComfortZone)
          ? (d.eyeComfortZone as EyeComfortZone)
          : 'top-right',
        hudOpacity: clampNum(Number(d.hudOpacity), 0.2, 1.0, 0.84),
        voicePitchHz: clampNum(Number(d.voicePitchHz), 50, 450, 145),
        voiceEnergyRms: clampNum(Number(d.voiceEnergyRms), 0, 1.0, 0.06),
        voiceCalibrated: Boolean(d.voiceCalibrated),
        onboardingCompleted: Boolean(d.onboardingCompleted),
        updatedAtMs: Date.now(),
      };
      saveLocalProfile(profile);
    } else {
      const seeded = { ...loadLocalProfile(), ownerId: uid };
      await syncProfileToFirestore(seeded);
      profile = seeded;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, profilePath);
  }

  const filesPath = `users/${uid}/files`;
  const files: HuxWorkspaceFileData[] = [];
  try {
    const q = query(
      collection(db, 'users', uid, 'files'),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(25),
    );
    const snap = await getDocs(q);
    snap.forEach((docSnap) => {
      const d = docSnap.data();
      files.push({
        fileId: String(d.fileId || docSnap.id),
        ownerId: uid,
        name: String(d.name || 'untitled.html').slice(0, 120),
        language: VALID_LANGUAGES.has(d.language as HuxFileLanguage)
          ? (d.language as HuxFileLanguage)
          : 'html',
        content: String(d.content || '').slice(0, 60000),
        opacity: clampNum(Number(d.opacity), 0.15, 1.0, 0.88),
        pinnedToHud: Boolean(d.pinnedToHud),
        updatedAtMs: Date.now(),
      });
    });
    if (files.length > 0) saveLocalFiles(files);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, filesPath);
  }

  const messagesPath = `users/${uid}/messages`;
  const messages: HuxMessageItemData[] = [];
  try {
    const q = query(
      collection(db, 'users', uid, 'messages'),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(25),
    );
    const snap = await getDocs(q);
    snap.forEach((docSnap) => {
      const d = docSnap.data();
      messages.push({
        messageId: String(d.messageId || docSnap.id),
        ownerId: uid,
        recipient: String(d.recipient || 'General').slice(0, 100),
        body: String(d.body || '').slice(0, 2000),
        tone: VALID_TONES.has(d.tone as HuxToneLabel) ? (d.tone as HuxToneLabel) : 'calm',
        status: d.status === 'archived' || d.status === 'draft' ? d.status : 'sent',
        updatedAtMs: Date.now(),
      });
    });
    if (messages.length > 0) saveLocalMessages(messages);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, messagesPath);
  }

  return {
    profile,
    files: files.length > 0 ? files : loadLocalFiles(),
    messages: messages.length > 0 ? messages : loadLocalMessages(),
  };
}

export async function saveWorkspaceFileToFirestore(
  file: HuxWorkspaceFileData,
  allFiles: HuxWorkspaceFileData[],
): Promise<void> {
  saveLocalFiles(allFiles);
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const uid = sanitizeId(user.uid, 'user');
  const fid = sanitizeId(file.fileId, 'file');
  const path = `users/${uid}/files/${fid}`;
  const ref = doc(db, 'users', uid, 'files', fid);

  const sanitized = {
    fileId: fid,
    ownerId: uid,
    name: (file.name || 'artifact.html').trim().slice(0, 120) || 'artifact.html',
    language: VALID_LANGUAGES.has(file.language) ? file.language : 'html',
    content: (file.content || '<!-- empty -->').slice(0, 60000) || '<!-- empty -->',
    opacity: clampNum(file.opacity, 0.15, 1.0, 0.88),
    pinnedToHud: Boolean(file.pinnedToHud),
  };

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: sanitized.name,
        language: sanitized.language,
        content: sanitized.content,
        opacity: sanitized.opacity,
        pinnedToHud: sanitized.pinnedToHud,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteWorkspaceFileFromFirestore(
  fileId: string,
  remainingFiles: HuxWorkspaceFileData[],
): Promise<void> {
  saveLocalFiles(remainingFiles);
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const uid = sanitizeId(user.uid, 'user');
  const fid = sanitizeId(fileId, 'file');
  const path = `users/${uid}/files/${fid}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'files', fid));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function saveMessageToFirestore(
  msg: HuxMessageItemData,
  allMessages: HuxMessageItemData[],
): Promise<void> {
  saveLocalMessages(allMessages);
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const uid = sanitizeId(user.uid, 'user');
  const mid = sanitizeId(msg.messageId, 'msg');
  const path = `users/${uid}/messages/${mid}`;
  const ref = doc(db, 'users', uid, 'messages', mid);

  const sanitized = {
    messageId: mid,
    ownerId: uid,
    recipient: (msg.recipient || 'General').trim().slice(0, 100) || 'General',
    body: (msg.body || '...').trim().slice(0, 2000) || '...',
    tone: VALID_TONES.has(msg.tone) ? msg.tone : 'calm',
    status: msg.status === 'draft' || msg.status === 'archived' ? msg.status : 'sent',
  };

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        recipient: sanitized.recipient,
        body: sanitized.body,
        tone: sanitized.tone,
        status: sanitized.status,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export function loadLocalMemories(): HuxMemoryItemData[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LS_MEMORIES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as HuxMemoryItemData[]).slice(0, 60) : [];
  } catch {
    return [];
  }
}

export function saveLocalMemories(memories: HuxMemoryItemData[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LS_MEMORIES_KEY, JSON.stringify(memories.slice(0, 60)));
  } catch {
    // Ignore storage quota
  }
}

export async function saveMemoryToFirestore(
  memory: HuxMemoryItemData,
  allMemories: HuxMemoryItemData[],
): Promise<void> {
  saveLocalMemories(allMemories);
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const uid = sanitizeId(user.uid, 'user');
  const mid = sanitizeId(memory.memoryId, 'mem');
  const path = `users/${uid}/memories/${mid}`;
  const ref = doc(db, 'users', uid, 'memories', mid);

  const sanitized = {
    memoryId: mid,
    ownerId: uid,
    subject: (memory.subject || 'Observation').trim().slice(0, 120) || 'Observation',
    summary: (memory.summary || '...').trim().slice(0, 2000) || '...',
    category: VALID_MEMORY_CATEGORIES.has(memory.category) ? memory.category : 'scan',
  };

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        subject: sanitized.subject,
        summary: sanitized.summary,
        category: sanitized.category,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function persistMemoryItem(
  memory: HuxMemoryItemData,
  allMemories?: HuxMemoryItemData[],
): Promise<void> {
  const list = allMemories ?? [
    memory,
    ...loadLocalMemories().filter((m) => m.memoryId !== memory.memoryId),
  ];
  await saveMemoryToFirestore(memory, list);
}

export async function fetchMemoriesFromFirestore(): Promise<HuxMemoryItemData[]> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    return loadLocalMemories();
  }
  const uid = sanitizeId(user.uid, 'user');
  const memoriesPath = `users/${uid}/memories`;
  const memories: HuxMemoryItemData[] = [];
  try {
    const q = query(
      collection(db, 'users', uid, 'memories'),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(40),
    );
    const snap = await getDocs(q);
    snap.forEach((docSnap) => {
      const d = docSnap.data();
      memories.push({
        memoryId: String(d.memoryId || docSnap.id),
        ownerId: uid,
        subject: String(d.subject || 'Observation').slice(0, 120),
        summary: String(d.summary || '').slice(0, 2000),
        category: VALID_MEMORY_CATEGORIES.has(d.category as HuxMemoryCategory)
          ? (d.category as HuxMemoryCategory)
          : 'scan',
        updatedAtMs: Date.now(),
      });
    });
    if (memories.length > 0) saveLocalMemories(memories);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, memoriesPath);
  }
  return memories.length > 0 ? memories : loadLocalMemories();
}

/**
 * Matches a spoken file request (e.g., "show me my notes", "open telemetry", "show me project brief")
 * against stored workspace files by normalized token overlap and substring scoring.
 */
export function findFileByVoiceQuery(
  files: HuxWorkspaceFileData[],
  queryText: string,
): HuxWorkspaceFileData | null {
  const q = queryText
    .toLowerCase()
    .replace(/\b(?:my|the|file|document|doc|note|code|page|html|svg)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!q || files.length === 0) return files[0] ?? null;

  const qTokens = q.split(/\s+/).filter((t) => t.length >= 2);
  let best: HuxWorkspaceFileData | null = null;
  let bestScore = 0;

  for (const file of files) {
    const normName = file.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const normContent = file.content.slice(0, 320).toLowerCase();
    let score = 0;
    if (normName === q) score += 10;
    else if (normName.includes(q)) score += 6;
    for (const tok of qTokens) {
      if (normName.includes(tok)) score += 3;
      else if (normContent.includes(tok)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = file;
    }
  }
  return bestScore > 0 ? best : null;
}

export const persistUserProfile = syncProfileToFirestore;

export async function persistWorkspaceFile(
  file: HuxWorkspaceFileData,
  allFiles?: HuxWorkspaceFileData[],
): Promise<void> {
  const list = allFiles ?? [file, ...loadLocalFiles().filter((f) => f.fileId !== file.fileId)];
  await saveWorkspaceFileToFirestore(file, list);
}

export async function deleteWorkspaceFile(
  fileId: string,
  remainingFiles?: HuxWorkspaceFileData[],
): Promise<void> {
  const list = remainingFiles ?? loadLocalFiles().filter((f) => f.fileId !== fileId);
  await deleteWorkspaceFileFromFirestore(fileId, list);
}

export async function persistMessageItem(
  msg: HuxMessageItemData,
  allMessages?: HuxMessageItemData[],
): Promise<void> {
  const list = allMessages ?? [msg, ...loadLocalMessages().filter((m) => m.messageId !== msg.messageId)];
  await saveMessageToFirestore(msg, list);
}
