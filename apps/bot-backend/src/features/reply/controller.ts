import { Request, Response } from 'express';
import { ReplyTaskUseCase } from './usecase';
import { isAllowedDomain } from '../../utils/image';
import { handleControllerError } from '../../utils/httpError';

/**
 * Controller for handling reply task HTTP requests.
 * Responsible for receiving task payloads and delegating to the ReplyTaskUseCase.
 */
export class ReplyTaskController {
    /**
     * Initializes the controller with the required use case and allowed image host allowlist.
     *
     * @param useCase The use case to execute for reply tasks.
     * @param allowedImageDomains Domain allowlist governing validated inbound media URLs.
     */
    constructor(
        private readonly useCase: ReplyTaskUseCase,
        private readonly allowedImageDomains: readonly string[],
    ) {}

    /**
     * Handles the HTTP request for processing a reply task.
     * Validates the payload and triggers the use case.
     * 
     * @param req The Express Request object containing the task payload in the body.
     * @param res The Express Response object.
     * @returns A promise that resolves when the response is sent.
     */
    handle = async (req: Request, res: Response): Promise<void> => {
        try {
            const { tweetId, text, authorId, mediaUrls, inReplyToTweetId } = req.body;
            if (!tweetId || !text || !authorId) {
                res.status(400).json({ error: 'Missing required task payload fields' });
                return;
            }

            let validatedMediaUrls: string[] | undefined;
            if (Array.isArray(mediaUrls)) {
                validatedMediaUrls = [];
                for (const url of mediaUrls) {
                    if (typeof url !== 'string') {
                        throw new Error(`Invalid media URL format: ${String(url)}`);
                    }
                    const parsed = new URL(url);
                    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
                        throw new Error(`Invalid protocol for media URL: ${url}`);
                    }
                    if (!isAllowedDomain(parsed.hostname, this.allowedImageDomains)) {
                        throw new Error(`Disallowed image host "${parsed.hostname}" for media URL: ${url}`);
                    }
                    validatedMediaUrls.push(url);
                }
            }

            const result = await this.useCase.execute({
                tweetId,
                text,
                authorId,
                mediaUrls: validatedMediaUrls,
                inReplyToTweetId: typeof inReplyToTweetId === 'string' ? inReplyToTweetId : undefined,
            });
            res.status(200).json(result);
        } catch (e) {
            handleControllerError(res, e, 'reply error');
        }
    };
}