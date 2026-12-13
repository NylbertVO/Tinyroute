import { auth } from '../firebase';
import type { ShortLink } from '../types/link';

export class LinksApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'LinksApiError';
    this.status = status;
  }
}

async function sendAuthenticatedLinkRequest(
  path: string,
  method: 'POST' | 'PATCH',
  idToken: string,
  payload: unknown,
): Promise<Response> {
  try {
    return await fetch(path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new LinksApiError(
      'Unable to reach TinyRoute right now. Check your connection and try again.',
      0,
    );
  }
}

async function executeLinkMutation(
  path: string,
  method: 'POST' | 'PATCH',
  payload: unknown,
  fallbackError: string,
): Promise<ShortLink> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new LinksApiError('Please sign in to manage your short links.', 401);
  }

  let idToken = await currentUser.getIdToken();
  let response = await sendAuthenticatedLinkRequest(path, method, idToken, payload);

  // Retry once with a force-refreshed token if the previous token expired
  if (response.status === 401) {
    idToken = await currentUser.getIdToken(true);
    response = await sendAuthenticatedLinkRequest(path, method, idToken, payload);
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const message =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : fallbackError;
    throw new LinksApiError(message, response.status);
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('link' in parsed) ||
    !(parsed as { link?: unknown }).link
  ) {
    throw new LinksApiError(
      'Unexpected server response while saving link.',
      500,
    );
  }

  return (parsed as { link: ShortLink }).link;
}

export const linksApi = {
  createLink(payload: {
    originalUrl: string;
    customAlias?: string;
    tags?: string[];
  }): Promise<ShortLink> {
    return executeLinkMutation(
      '/api/links',
      'POST',
      payload,
      'Unable to save link right now. Please try again shortly.',
    );
  },

  updateLink(
    linkId: string,
    payload: {
      originalUrl: string;
      shortCode: string;
      tags: string[];
      isActive: boolean;
    },
  ): Promise<ShortLink> {
    return executeLinkMutation(
      `/api/links/${encodeURIComponent(linkId)}`,
      'PATCH',
      payload,
      'Unable to update this link right now. Please try again shortly.',
    );
  },
};
