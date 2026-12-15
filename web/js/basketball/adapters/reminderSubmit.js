/* FunReminder Basketball V2 · adapters/reminderSubmit.js (Phase 03). Pure ES module.
 *
 * The ONLY path from basketball to the reminder API. Held exclusively by Reminder Mode (hoopMode.js creates it
 * and passes it to nothing else); Free Play / ban free play never receive it, so they cannot submit.
 *
 * Idempotent per armId (one armed reminder can span several missed shots, so the key is the arm, not the
 * release). submit(armId) checks, in order: valid id, not already claimed, still the CURRENT arm, allowed
 * (reminder mode on, not free play, not banned: re-read at call time). Then it CLAIMS the armId and only after
 * that invokes `send(armId)`, so a re-entrant or repeated call during send() is a no-op. A claim is never
 * released (a failed send is not retried automatically: the page's own flow reports errors to the user).
 */
export const SUBMIT_RESULTS = Object.freeze(['sent', 'duplicate', 'stale', 'blocked', 'invalid']);

/**
 * @param {{ send: (armId:number) => void, currentArmId: () => number|null, allowed: () => boolean }} deps
 */
export function createReminderSubmitter(deps) {
    if (!deps || typeof deps.send !== 'function' || typeof deps.currentArmId !== 'function' || typeof deps.allowed !== 'function')
        throw new Error('createReminderSubmitter: send, currentArmId and allowed are required');
    const claimed = new Set();
    let sent = 0;
    function submit(armId) {
        if (!Number.isInteger(armId) || armId <= 0) return 'invalid';
        if (claimed.has(armId)) return 'duplicate';
        if (deps.currentArmId() !== armId) return 'stale';
        if (!deps.allowed()) return 'blocked';
        claimed.add(armId);                 // claim BEFORE the host send action
        sent++;
        deps.send(armId);
        return 'sent';
    }
    return Object.freeze({
        submit,
        isClaimed: id => claimed.has(id),
        get sent() { return sent; }
    });
}
