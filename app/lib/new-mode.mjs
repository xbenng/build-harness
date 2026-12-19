// The permission mode new chats start in (App Settings → "Permission mode for new chats"; prefs.newMode). Unset = "Run freely"
// (bypassPermissions), build's default since Sean's round 2. A chat keeps its own mode afterwards (its settings sheet, Shift+Tab).
import { HttpError } from './http.mjs';

export const NEW_MODES = ['bypassPermissions', 'auto', 'acceptEdits', 'default', 'plan'];
// the mode create() stores on a new chat, or null for build's default
export const newModeOf = (P) => (P?.newMode && P.newMode !== 'bypassPermissions' && NEW_MODES.includes(P.newMode) ? P.newMode : null);
// PUT /api/prefs { newMode }: validated, saved, applied to chat.newMode at once; false when the body has none
export function putNewMode(P, b, ev, chat) {
	if (b.newMode == null) return false;
	if (!NEW_MODES.includes(b.newMode)) throw new HttpError(400, `newMode is one of ${NEW_MODES.join(', ')}`);
	P.newMode = ev.newMode = b.newMode; chat.newMode = newModeOf(P);
	return true;
}
