/** SISO: Agent Base's web view (WKWebView under App Transport Security) and any https page refuse plain-http hosts
 * other than this machine, so adding one fails with a bare fetch error (Shaan, 17 Oct: "could not fetch the backend").
 * Electron's desktop shell is exempt. Answers the hint to show, or null when http is not the likely cause. */
export function insecureHostHint(
  host: string,
  options: { readonly desktop: boolean },
): string | null {
  if (options.desktop) return null;
  let url: URL;
  try {
    url = new URL(
      /^[a-z][a-z\d+.-]*:\/\//i.test(host.trim()) ? host.trim() : `http://${host.trim()}`,
    );
  } catch {
    return null;
  }
  if (url.protocol !== "http:") return null;
  const name = url.hostname.replace(/^\[|\]$/g, "");
  if (name === "localhost" || name === "::1" || name.startsWith("127.")) return null;
  return `${url.host} is plain http, which Agent Base and secure pages block. Use the machine's https address (for a tailnet machine, its tailscale serve URL, https://<machine>.<tailnet>.ts.net:<port>).`;
}
