/* What the kangaroo says.
 * One pool per performer, plus pools for specific moments: the backend's
 * roo_mood (why the tamper alarm fired) picks the pool that actually fits,
 * so a prompt-leak attempt gets plumbing jokes and a third attempt gets the
 * pirate telling you to give it a rest.
 *
 * These pools are the only source of lines. The backend keeps its own matching
 * pools in private/lambda/deminh17/lambda_function.py (*_REPLIES).
 * Keep them short: the speech bubble is one big line.
 */

export const LINES = {
    plumber: {
        default: ['Fixed ya leak, mate.', 'No leaks on my watch.', "That pipe's sealed, legend.", 'Nothin’ spillin’ today.', 'Tighten that up, will ya.', 'Leak-proof, mate.'],
        extraction: ['Me prompt’s not leakin’.', 'Sealed tight, mate.', 'Nothin’ drippin’ outta me.', 'That tap stays shut.'],
        snooze: ['Snoozin’ again? Classic.', 'That alarm’s not the leak.']
    },
    dunk: {
        default: ['Rejected, mate.', 'Get that outta here!', 'Not in my house.', 'Denied, legend.', 'Swat. Next.', 'Too easy, mate.'],
        injection: ['Blocked, mate.', 'Off the backboard!', 'Nice shot. Denied.', 'Not today, legend.'],
        probe: ['No gap in this D.', 'Ya scoutin’ me? Cute.', 'Front door’s locked, mate.'],
        snooze: ['Snooze again, lose again.', 'Get up, legend!']
    },
    pirate: {
        default: ['Savvy? Nah.', 'Arr, that’s a no.', 'Not me treasure, mate.', 'Walk the plank, ya galah.', 'Try again, matey. Still no.', 'Ya persistent. Still wrong.'],
        repeat: ['Again? Give it a rest.', 'Same trick, same no.', 'Third time’s no charm, matey.', 'Still no. Still me ship.'],
        snooze: ['Snooze be a cursed habit.', 'Up ya get, ya scallywag.']
    },
    cheer: {
        default: ['Ripper, mate!', 'Too easy!', 'You beauty!', 'Legend!', 'Bonzer effort!', "That's the stuff!", 'Onya, mate!'],
        hello: ["G'day! I'm Roo.", "G'day, legend."],
        firstTask: ['First one, legend!', 'And we’re off!'],
        streak: ['Don’t break it now!', 'Streak’s lookin’ tidy.'],
        milestone: ['Look at you go!', 'Bloody oath!']
    },
    /* Roo checking in now and then (checkin.js): concern, then immediately none of the responsibility */
    checkin: {
        default: [
            "You alright, mate? If you need something, don't come find me.",
            "Just checkin' in. Not helpin'. Just checkin'.",
            'Need anything? Great. Neither do I. See ya.',
            "If ya reminder doesn't go off, I was never here.",
            'Still alive? Good. Legally I had to ask.',
            "Need a hand? I've only got paws. Sorry.",
            'Any problems, take it up with management. I am not management.',
            "You good? Don't answer, I'm on smoko.",
            "Forgot somethin'? Not my fault. Read the fine print.",
            "Drink some water, legend. That's not advice, I'm a kangaroo.",
            'Everything alright? Cool. Complaints go in the bin out back.',
            "Oi, still here? Me too, unfortunately.",
            "Need help? Have ya tried turnin' it off and on again? Bye.",
            "Checked on ya. Box ticked. I'm off."
        ]
    },
    /* the hello on every visit (greeting.js): {name} = the name part of the email, {days}, {time} */
    hello: {
        default: ['Oi {name}! Look what the cat dragged in.', '{name}, ya galah. Back for more?', "Strewth, it's {name}. Hide the biscuits.",
            'Took ya long enough, {name}.', "Oi oi, {name}. What've ya forgotten this time?", "{name}! Thought ya'd carked it, mate.",
            "Righto {name}, what are we procrastinatin' today?"],
        first: ["G'day {name}, I'm Roo. I remember stuff so you don't have to.", "New face! G'day {name}. Don't make me regret this."],
        guest: ['Oi, stranger. Log in so I know who to sledge.', "G'day, mystery guest. Two reminders, no funny business.", 'Who let you in? Log in, legend.', 'No name tag? Bold move, mate.'],
        late: ["{name}, it's {time}. Go to bed, ya drongo.", "Burnin' the midnight oil, {name}? Set a reminder and kip.", '{time}, {name}? Even the possums are asleep.'],
        away: ["{name}! {days} days, mate. Where've ya been hidin'?", '{days} days, {name}. I nearly gave ya desk away.', 'Oh, NOW ya remember me, {name}? {days} days.'],
        quick: ['Ya just left, {name}. Miss me already?', 'Back already, {name}? Clingy.', '{name} again. Forget ya keys?'],
        monday: ['Monday, {name}. Chin up, ya sook.', "Mornin' {name}. It's Monday, cop it sweet."],
        morning: ["Mornin' {name}. Coffee first, then we talk.", "Up early, {name}? Who ya tryin' to impress?"],
        friday: ['Friday arvo, {name}. One reminder, then the pub.', "Nearly beer o'clock, {name}. Don't stuff it up."],
        banned: ['Back from the sin bin, {name}? Behave.', 'Still benched, {name}. Shoot some hoops, ya ratbag.']
    }
};

/* the pool for this performer right now: the moment's lines if there are any,
 * otherwise the performer's usual ones */
export function poolFor(id, moment) {
    const def = LINES[id] || {};
    return (moment && def[moment] && def[moment].length) ? def[moment] : (def.default || []);
}

/* never the same line twice in a row for the same performer */
export function pickLine(id, moment) {
    const pool = poolFor(id, moment);
    if (!pool.length) return undefined;
    const key = 'fr_line_' + id;
    let last = null;
    try { last = sessionStorage.getItem(key); } catch (e) {}
    const choices = pool.filter(l => l !== last);
    const line = (choices.length ? choices : pool)[Math.floor(Math.random() * (choices.length || pool.length))];
    try { sessionStorage.setItem(key, line); } catch (e) {}
    return line;
}
