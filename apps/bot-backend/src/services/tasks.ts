/**
 * @fileoverview Constructor-DI Google Cloud Tasks service implementation.
 * Handles asynchronous task enqueueing with strict protobuf typing and OIDC authentication.
 */

import { CloudTasksClient, type protos } from '@google-cloud/tasks';
import { sanitizeTransactionIdForLog } from '@rebecca/types';
import type { ITasksService } from '../types';
import { logger } from '../utils/logger';

/** Required runtime settings for {@link CloudTasksService}. */
export interface CloudTasksConfig {
  readonly projectId?: string;
  readonly location: string;
  readonly queueName: string;
  readonly workerUrl?: string;
  /**
   * Single service account email or comma-separated OIDC caller allowlist.
   * When comma-separated, the first non-empty email is used as the Cloud Tasks OIDC signer.
   */
  readonly serviceAccountEmail?: string;
}

/**
 * Extracts the primary (first non-empty) service account email from a single email
 * or comma-separated `SERVICE_ACCOUNT_EMAIL` allowlist.
 *
 * `SERVICE_ACCOUNT_EMAIL` may contain multiple principals for inbound OIDC verification
 * on `/batch/*` and `/worker/*`, whereas Google Cloud Tasks requires exactly one email
 * address in `httpRequest.oidcToken.serviceAccountEmail`.
 *
 * @returns Trimmed primary service account email, or `undefined` when unset or blank.
 */
export function resolvePrimaryServiceAccountEmail(
  rawServiceAccountEmail?: string,
): string | undefined {
  if (!rawServiceAccountEmail) {
    return undefined;
  }
  const primary = rawServiceAccountEmail
    .split(',')
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  return primary;
}

/**
 * Enqueues HTTP POST tasks into Google Cloud Tasks for asynchronous worker processing.
 */
export class CloudTasksService implements ITasksService {
  private client: CloudTasksClient | null = null;

  constructor(
    private readonly config: CloudTasksConfig,
    injectedClient?: CloudTasksClient,
  ) {
    if (injectedClient) {
      this.client = injectedClient;
    }
  }

  private getClient(): CloudTasksClient {
    if (!this.client) {
      try {
        this.client = new CloudTasksClient();
      } catch (e) {
        logger.warn('Cloud Tasks Client could not be initialized', {
          error: e instanceof Error ? e.message : String(e),
        });
        throw new Error('Cloud Tasks client not initialized', { cause: e });
      }
    }
    return this.client;
  }

  private async enqueueTask(
    workerPath: '/worker/reply' | '/worker/support-post',
    payload: Record<string, unknown>,
    delaySeconds: number,
    logLabel: string,
    logMetadata: Record<string, unknown> = {},
  ): Promise<protos.google.cloud.tasks.v2.ITask> {
    const { projectId, queueName, location, workerUrl, serviceAccountEmail } = this.config;
    if (!projectId || !queueName || !location || !workerUrl) {
      throw new Error(
        'Cloud Tasks configuration missing (projectId, queueName, location, or workerUrl not set)',
      );
    }

    const cTasksClient = this.getClient();
    const parent = cTasksClient.queuePath(projectId, location, queueName);
    const primaryServiceAccountEmail = resolvePrimaryServiceAccountEmail(serviceAccountEmail);

    const task: protos.google.cloud.tasks.v2.ITask = {
      httpRequest: {
        httpMethod: 'POST',
        url: `${workerUrl}${workerPath}`,
        headers: {
          'Content-Type': 'application/json',
        },
        body: Buffer.from(JSON.stringify(payload)).toString('base64'),
        oidcToken: {
          ...(primaryServiceAccountEmail ? { serviceAccountEmail: primaryServiceAccountEmail } : {}),
          audience: workerUrl,
        },
      },
    };

    if (delaySeconds > 0) {
      task.scheduleTime = {
        seconds: delaySeconds + Date.now() / 1000,
      };
    }

    try {
      const [response] = await cTasksClient.createTask({ parent, task });
      logger.info(logLabel, { taskName: response.name, ...logMetadata });
      return response;
    } catch (error) {
      logger.error(`Error enqueuing task to ${workerPath}`, error);
      throw error;
    }
  }

  /**
   * Enqueues a reply task targeted at `/worker/reply`.
   *
   * @throws Error When Cloud Tasks configuration is missing, client fails to initialize, or API rejects the task.
   */
  public enqueueReplyTask(
    payload: Record<string, unknown>,
    delaySeconds = 0,
  ): Promise<protos.google.cloud.tasks.v2.ITask> {
    return this.enqueueTask('/worker/reply', payload, delaySeconds, 'Created task');
  }

  /**
   * Enqueues a supporter appreciation post task targeted at `/worker/support-post`.
   *
   * @throws Error When Cloud Tasks configuration is missing, client fails to initialize, or API rejects the task.
   */
  public enqueueSupportTask(
    payload: { transactionId: string },
    delaySeconds = 0,
  ): Promise<protos.google.cloud.tasks.v2.ITask> {
    return this.enqueueTask(
      '/worker/support-post',
      payload,
      delaySeconds,
      'Created support post task',
      { transactionId: sanitizeTransactionIdForLog(payload.transactionId) },
    );
  }
}
