import { Request } from 'express';
import { OAuth2Client } from 'google-auth-library';
import crypto from 'crypto';
import { logger } from '../utils/logger';

const client = new OAuth2Client();

/**
 * Validates a pre-shared secret using constant-time comparison to prevent timing attacks.
 */
export const verifySecret = (secretHeader: string, fallbackSecret: string | undefined): boolean => {
    if (!fallbackSecret || !secretHeader) {
        return false;
    }

    try {
        const providedBuffer = Buffer.from(secretHeader, 'utf8');
        const expectedBuffer = Buffer.from(fallbackSecret, 'utf8');

        if (providedBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(providedBuffer, expectedBuffer)) {
            return true;
        }
    } catch (err) {
        logger.warn('Error during secret comparison', { err });
    }

    return false;
};

/**
 * Validates a Google OIDC ID token against an expected audience and mandatory service account email.
 */
export const verifyOidcToken = async (
    authHeader: string,
    expectedAudience: string | undefined,
    expectedServiceAccountEmail?: string
): Promise<boolean> => {
    if (!expectedAudience || !expectedServiceAccountEmail || !authHeader) {
        return false;
    }

    const token = authHeader.replace(/^bearer\s+/i, '').trim();
    if (!token) {
        return false;
    }

    try {
        const ticket = await client.verifyIdToken({
            idToken: token,
            audience: expectedAudience,
        });
        const payload = ticket.getPayload();

        if (payload && (payload.iss === 'https://accounts.google.com' || payload.iss === 'accounts.google.com')) {
            const tokenEmail = payload.email?.toLowerCase().trim();
            const allowedEmails = expectedServiceAccountEmail
                .split(',')
                .map((e) => e.trim().toLowerCase())
                .filter(Boolean);
            if (!tokenEmail || payload.email_verified === false || !allowedEmails.includes(tokenEmail)) {
                logger.warn('[Security Alert] OIDC token service account email mismatch', {
                    expected: allowedEmails.join(','),
                    received: tokenEmail,
                });
                return false;
            }
            return true;
        }
        return false;
    } catch (e) {
        logger.warn('OIDC token verification failed', { error: (e as Error).message });
        return false;
    }
};

/**
 * Authenticates server-to-server requests by verifying a Google OIDC token or a fallback shared secret.
 *
 * Authentication scheme is determined by the server configuration:
 * - **OIDC Scheme**: Verifies the Google OIDC ID token against `expectedAudience` and
 *   `expectedServiceAccountEmail`.
 * - **Shared Secret Scheme**: When `fallbackSecret` is configured (local development only),
 *   constant-time comparison validates the designated secret header. On deployed cloud runtimes
 *   (`isDeployedRuntime === true` or `fallbackSecret` unset), `verifySecret` always returns `false`.
 *
 * @param req - The Express request object containing the authorization headers.
 * @param expectedAudience - The expected audience claim for the OIDC token (typically the service URL).
 * @param fallbackSecret - The pre-shared secret key used for shared-secret authentication.
 * @param secretHeaderName - The name of the custom HTTP header that carries the fallback secret.
 * @param expectedServiceAccountEmail - Expected service account email allowlist (comma-separated); optional in signature, but fails closed when omitted.
 * @param isDeployedRuntime - Whether the service runs in a deployed cloud environment; defaults to
 *   `true` (fail-closed) so callers must opt in explicitly for local shared-secret authentication.
 * @returns A promise that resolves to `true` if the request is successfully authenticated; otherwise `false`.
 */
export const verifyServerToServerAuth = async (
    req: Request,
    expectedAudience: string | undefined,
    fallbackSecret: string | undefined,
    secretHeaderName: string,
    expectedServiceAccountEmail?: string,
    isDeployedRuntime: boolean = true
): Promise<boolean> => {
    const rawSecret = req.headers[secretHeaderName.toLowerCase()];
    const secretHeader = typeof rawSecret === 'string' ? rawSecret.trim() : '';
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';

    // Verify via Google OIDC ID token or local-only pre-shared secret (timing-safe).
    // Defense-in-depth: never accept shared secrets on deployed cloud runtimes even if misconfigured.
    const effectiveFallbackSecret = isDeployedRuntime ? undefined : fallbackSecret;
    return (
        (await verifyOidcToken(authHeader, expectedAudience, expectedServiceAccountEmail)) ||
        verifySecret(secretHeader, effectiveFallbackSecret)
    );
};
