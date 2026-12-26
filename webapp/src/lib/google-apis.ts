import { auth, calendar } from "@googleapis/calendar";
import { oauth2 } from "@googleapis/oauth2";
import { people } from "@googleapis/people";

export type { calendar_v3 } from "@googleapis/calendar";

/**
 * The three Google APIs Tiedenwerk uses, under the names the `googleapis`
 * package gives them. That package carries every Google API there is: an
 * 11.8 MB server file and some 80 MB of memory more than these three.
 *
 * Import it with `import()` once a Google connection is known to exist, so a
 * household without Google never loads it (the crons run on every install).
 */
export const google = { auth, calendar, oauth2, people };
