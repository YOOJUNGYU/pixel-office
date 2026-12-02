/** POST JSON to this page's server (`/api/<path>`): the phone listener or the PC's loopback one. */
export async function post(path: string, body: unknown) {
  return fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
