export async function request(token: string, route: string, options?: RequestInit) {
  const headers = new Headers(options?.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch('/api' + route, { ...options, headers });
  if (!response.ok) {
    const error = await response.json().catch(() => undefined);
    throw new Error(error?.error?.message ?? `Request failed (${response.status}).`);
  }
  return response;
}

export async function json<T>(token: string, route: string, options?: RequestInit): Promise<T> {
  return (await request(token, route, options)).json();
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'The request could not be completed.';
}
