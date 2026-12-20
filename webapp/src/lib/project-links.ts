/** Only public project pages. Never put a server address, code or deep link in a share. */
export function projectLinks(locale: string) {
  return locale === "de"
    ? { site: "https://tiedenwerk.com/de", install: "https://tiedenwerk.com/de/installation" }
    : { site: "https://tiedenwerk.com/", install: "https://tiedenwerk.com/install" };
}
