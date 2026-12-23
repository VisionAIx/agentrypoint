/** An agent's address: where it publishes its keys, and what it is called once a signature checks out. */

export const DIRECTORY_PATH = '/.well-known/http-message-signatures-directory';

/**
 * The address in its one form, or null when it is not a plain `https` address. A site stands for the
 * key directory at its fixed path, so both are called by the site: `https://agent.example`. Any other
 * path is kept, because an address on a shared host is not the host's own.
 *
 * A query string is refused. The draft has a verifier fetch it and then leave it out of the name,
 * which would give everyone who can put something behind a query on a host the same name.
 */
export function agentAddress(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname === '' || url.username || url.password) return null;
  if (/[?#]/.test(text)) return null;
  return url.pathname === '/' || url.pathname === DIRECTORY_PATH ? url.origin : url.href;
}
