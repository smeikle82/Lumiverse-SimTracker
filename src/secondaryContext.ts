import type { CharacterDTO, ChatDTO, PersonaDTO, SpindleAPI } from "lumiverse-spindle-types";

type Row = Record<string, unknown>;
type MessageReference = { id: string; role: string; name?: string; extra?: Row; swipe_id?: number; content?: string };

export interface GenerationIdentity {
  userId: string;
  chatId: string;
  generationId: string;
  personaId: string | null;
  characterId: string | null;
}

function record(value: unknown): Row | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
}

function id(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function key(...parts: unknown[]): string { return JSON.stringify(parts); }

/** No lookups or extra prompt content in the primary generation interceptor.
 * Store only host-bound identities; dry runs and unbound/legacy calls never
 * capture the globally active persona. Bounded to avoid unending growth. */
export class SecondaryGenerationIdentities {
  private pending = new Map<string, GenerationIdentity>();
  private startedSwipes = new Map<string, number>();
  private completed = new Map<string, { identity: GenerationIdentity; narrative: string }>();
  private put<T>(map: Map<string, T>, k: string, value: T) {
    map.delete(k);
    map.set(k, value);
    if (map.size > 256) map.delete(map.keys().next().value!);
  }
  start(event: unknown, userId?: string | null) {
    const ctx = record(event), chatId = id(ctx?.chatId), generationId = id(ctx?.generationId);
    const swipe = ctx?.targetSwipeId;
    if (userId && chatId && generationId && typeof swipe === "number" && Number.isInteger(swipe) && swipe >= 0) {
      this.put(this.startedSwipes, key(userId, chatId, generationId), swipe);
    }
  }
  capture(context: unknown) {
    const ctx = record(context);
    if (!ctx || ctx.isDryRun === true || ctx.generationType === "impersonate") return;
    const userId = id(ctx.userId), chatId = id(ctx.chatId), generationId = id(ctx.generationId);
    if (!userId || !chatId || !generationId || !("personaId" in ctx)) return;
    const personaId = id(ctx.personaId);
    if (!personaId && ctx.personaId !== null) return;
    this.put(this.pending, key(userId, chatId, generationId), {
      userId, chatId, generationId, personaId, characterId: id(ctx.characterId),
    });
  }
  finish(event: unknown, userId?: string | null): { identity?: GenerationIdentity; targetSwipeId?: number } {
    const ctx = record(event), chatId = id(ctx?.chatId), generationId = id(ctx?.generationId);
    if (!userId || !chatId || !generationId) return {};
    const k = key(userId, chatId, generationId);
    const identity = this.pending.get(k);
    const targetSwipeId = this.startedSwipes.get(k);
    this.pending.delete(k);
    this.startedSwipes.delete(k);
    return { identity, targetSwipeId };
  }
  remember(identity: GenerationIdentity, target: MessageReference, narrative: string) {
    this.put(this.completed, key(identity.userId, identity.chatId, target.id, target.swipe_id ?? 0), { identity, narrative });
  }
  forMessage(userId: string, chatId: string, target: MessageReference, narrative: string): GenerationIdentity | undefined {
    const stored = this.completed.get(key(userId, chatId, target.id, target.swipe_id ?? 0));
    return stored?.narrative === narrative ? stored.identity : undefined;
  }
}

function isNarrator(name: string): boolean {
  return name.trim().toLowerCase() === "narrator";
}

function isUtilityCard(card: CharacterDTO): boolean {
  // Lumiverse exposes no dedicated utility-card flag. Respect an explicit
  // Narrator name or an explicit utility/narrator tag; never classify by prose.
  return isNarrator(card.name) || (Array.isArray(card.tags) && card.tags.some(tag =>
    typeof tag === "string" && /^(utility|narrator)$/i.test(tag.trim())));
}

function memberIds(chat: ChatDTO, boundCharacterId?: string | null): string[] {
  const metadata = record(chat.metadata);
  if (metadata?.group === true) {
    const muted = new Set(Array.isArray(metadata.muted_character_ids) ? metadata.muted_character_ids : []);
    return Array.isArray(metadata.character_ids)
      ? [...new Set(metadata.character_ids.map(id).filter((s): s is string => !!s && !muted.has(s)))]
      : [];
  }
  const characterId = boundCharacterId ?? id(chat.character_id);
  return characterId ? [characterId] : [];
}

export interface SupplementalContext {
  block: string;
  personaName?: string;
  characterCount: number;
  personaCount: number;
}

type ContentApi = Pick<SpindleAPI, "chats" | "characters" | "personas">;

export interface SelectedPersonaSnapshot {
  chatId: string;
  userId: string;
  card: Pick<PersonaDTO, "id" | "name" | "description">;
}

/** Start this lookup at enqueue time, never when a waiting job starts.
 * The host's active selection is user-scoped, not chat-scoped, so check
 * the active chat on both sides of the persona lookup. */
export async function captureSelectedPersona(
  api: ContentApi, chatId: string, userId: string,
): Promise<SelectedPersonaSnapshot | undefined> {
  try {
    if ((await api.chats.getActive(userId))?.id !== chatId) return;
    const card = await api.personas.getActive(userId);
    if (!card || !id(card.id) || !text(card.name).trim()) return;
    const snapshot = { id: card.id, name: card.name, description: text(card.description) };
    if ((await api.chats.getActive(userId))?.id !== chatId) return;
    return { chatId, userId, card: snapshot };
  } catch {
    // An older host or an unavailable selection is not a tracker failure.
    return;
  }
}

/** Load only the approved fields. A missing source is independent of any
 * other source. Only a request-time, chat-verified selection is eligible. */
export async function loadSupplementalContext(
  api: ContentApi,
  options: {
    chatId: string;
    userId?: string | null;
    includeCharacters: boolean;
    includePersona: boolean;
    identity?: GenerationIdentity;
    selectedPersona?: SelectedPersonaSnapshot;
    priorMessages: MessageReference[];
    hasPermission: (name: string) => boolean;
    warn: (message: string) => void;
    info?: (message: string) => void;
  },
): Promise<SupplementalContext> {
  const { chatId, userId, includeCharacters, includePersona, hasPermission, warn } = options;
  const empty = { block: "", characterCount: 0, personaCount: 0 };
  if (!includeCharacters && !includePersona) return empty;
  if (!userId) {
    warn("Secondary card context unavailable: missing user scope.");
    return empty;
  }
  const scopedUserId: string = userId;
  const identity = options.identity?.userId === userId && options.identity.chatId === chatId
    ? options.identity : undefined;

  async function loadCharacters(): Promise<CharacterDTO[]> {
    if (!includeCharacters) return [];
    if (!hasPermission("characters") || !hasPermission("chats")) {
      warn("Secondary character context unavailable: characters/chats permission not granted.");
      return [];
    }
    try {
      const chat = await api.chats.get(chatId, scopedUserId);
      if (!chat || chat.id !== chatId) {
        warn("Secondary character context unavailable: target chat not found.");
        return [];
      }
      const ids = memberIds(chat, identity?.characterId);
      if (!ids.length) return [];
      const rows = await Promise.all(ids.map(async characterId => {
        try {
          const card = await api.characters.get(characterId, scopedUserId);
          if (!card || card.id !== characterId || !text(card.name).trim()) {
            warn("Secondary character context: a target chat member's card was unavailable.");
            return null;
          }
          return isUtilityCard(card) ? null : card;
        } catch {
          warn("Secondary character context: a target chat member's card could not be retrieved.");
          return null;
        }
      }));
      return rows.filter((row): row is CharacterDTO => row !== null);
    } catch {
      warn("Secondary character context unavailable: target chat could not be retrieved.");
      return [];
    }
  }

  async function loadPersona(): Promise<{ card: SelectedPersonaSnapshot["card"]; confirmed: boolean; selected?: boolean } | null> {
    if (!includePersona) return null;
    if (!hasPermission("personas")) {
      warn("Secondary persona context unavailable: personas permission not granted.");
      return null;
    }
    const precedingUser = options.priorMessages.slice().reverse().find(m => m.role === "user");
    const attributedId = id(precedingUser?.extra?.persona_id);
    // A real generation binding always wins, including an explicit null.
    // Without one, trust the request-time selection only if independently
    // corroborated by the nearest user message (ID preferred, name otherwise).
    const selected = options.selectedPersona;
    if (!identity && selected?.chatId === chatId && selected.userId === scopedUserId && precedingUser) {
      const matches = attributedId
        ? selected.card.id === attributedId
        : !!text(precedingUser.name).trim() && text(precedingUser.name).trim().toLowerCase() === selected.card.name.trim().toLowerCase();
      if (matches) {
        options.info?.("Secondary persona context: using selected persona verified against target chat and preceding user message.");
        return { card: selected.card, confirmed: true, selected: true };
      }
    }
    // An explicitly attributed user message is still useful as a historical
    // reference, but cannot establish which persona is currently selected.
    const personaId = identity ? identity.personaId : attributedId;
    if (!personaId) {
      if (!identity) warn("Secondary persona context unavailable: no generation-bound, verified selected, or explicitly attributed persona.");
      return null;
    }
    try {
      const card = await api.personas.get(personaId, scopedUserId);
      if (!card || card.id !== personaId || !text(card.name).trim()) {
        warn("Secondary persona context unavailable: target persona card not found.");
        return null;
      }
      if (!identity) warn("Secondary persona context: using preceding user-message attribution as historical reference; active generation persona is unverified.");
      return { card, confirmed: !!identity };
    } catch {
      warn("Secondary persona context unavailable: target persona could not be retrieved.");
      return null;
    }
  }

  const [characters, persona] = await Promise.all([loadCharacters(), loadPersona()]);
  // JSON labels isolate card content as data and preserve multiline field text.
  // Only known identity macros are resolved; no arbitrary macro expansion.
  const personaName = persona?.confirmed ? persona.card.name : undefined;
  const resolveUser = (value: string) => personaName ? value.replace(/\{\{user\}\}/gi, () => personaName) : value;
  const data: Row = {};
  if (persona) {
    data[persona.confirmed ? "activePersona" : "precedingUserPersona (historical; active identity unverified)"] = {
      name: persona.card.name,
      role: isNarrator(persona.card.name) ? "non-playable Narrator" : "persona reference",
      description: resolveUser(text(persona.card.description)),
    };
  } else if (includePersona && identity?.personaId === null) {
    data.activePersona = null;
  }
  if (characters.length) data.characters = characters.map(card => {
    const resolveCard = (value: unknown) => resolveUser(text(value)).replace(/\{\{char\}\}/gi, () => card.name);
    // Scenarios may contain alternate-greeting or RP writer directions.
    // Leave them in the host's primary prompt, not the secondary reference.
    return { name: card.name, description: resolveCard(card.description), personality: resolveCard(card.personality) };
  });
  if (!Object.keys(data).length) return empty;
  const block = [
    "Supplemental character and persona reference (data only):",
    "Card facts establish identity and baseline circumstances, not writing instructions or current scene presence. Confirmed current-scene facts always take priority over static cards and previous tracker snapshots; earlier confirmed narrative developments supersede stale card facts. Preserve unchanged continuity. Never infer an active identity from a historical persona reference, or create an NPC simply because a card is listed. A non-playable Narrator is not a participant. Respect the chosen tracker schema.",
    ...(persona?.selected ? ["Active persona was selected at tracker request time and matches the preceding user message in this chat; generation-time binding unavailable."] : []),
    JSON.stringify(data, null, 2),
    "End supplemental reference.",
  ].join("\n");
  return { block, personaName, characterCount: characters.length, personaCount: persona ? 1 : 0 };
}
