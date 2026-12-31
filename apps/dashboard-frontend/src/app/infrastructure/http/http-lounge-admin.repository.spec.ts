import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { environment } from '../../../environments/environment';
import { LoungeAdminError } from '../../core/ports/lounge-admin.repository';
import { HttpLoungeAdminRepository } from './http-lounge-admin.repository';

describe('HttpLoungeAdminRepository', () => {
  let repo: HttpLoungeAdminRepository;
  let httpMock: HttpTestingController;
  const baseUrl = `${environment.apiUrl}/lounge`;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [provideZonelessChangeDetection(), HttpLoungeAdminRepository],
    });
    repo = TestBed.inject(HttpLoungeAdminRepository);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('calls sign-up cap settings GET and PATCH endpoints', async () => {
    const getP = repo.getSignupCapSettings();
    const getReq = httpMock.expectOne(`${baseUrl}/settings/signup-cap`);
    expect(getReq.request.method).toBe('GET');
    const dto = {
      overrideCap: null,
      todaySignupCount: 4,
      dateUtc: '2026-12-31',
      updatedAt: null,
      updatedBy: null,
    };
    getReq.flush(dto);
    expect(await getP).toEqual(dto);

    const patchP = repo.updateSignupCapSettings({ globalDailySignupCap: 0 });
    const patchReq = httpMock.expectOne(`${baseUrl}/settings/signup-cap`);
    expect(patchReq.request.method).toBe('PATCH');
    expect(patchReq.request.body).toEqual({ globalDailySignupCap: 0 });
    const updatedDto = {
      overrideCap: 0,
      todaySignupCount: 4,
      dateUtc: '2026-12-31',
      updatedAt: '2026-12-31T10:00:00.000Z',
      updatedBy: 'admin_1',
    };
    patchReq.flush(updatedDto);
    expect(await patchP).toEqual(updatedDto);
  });

  it('calls account list, detail, suspend, and unsuspend endpoints with encoded params', async () => {
    const listPromise = repo.listUsers({
      page: 2,
      limit: 10,
      status: 'SUSPENDED',
      tier: 'STANDARD',
      search: ' @user_1 ',
    });
    const listReq = httpMock.expectOne((req) => req.url === `${baseUrl}/users`);
    expect(listReq.request.params.get('page')).toBe('2');
    expect(listReq.request.params.get('limit')).toBe('10');
    expect(listReq.request.params.get('status')).toBe('SUSPENDED');
    expect(listReq.request.params.get('tier')).toBe('STANDARD');
    expect(listReq.request.params.get('search')).toBe('@user_1');
    listReq.flush({ data: [], meta: { totalItems: 0, totalPages: 1, currentPage: 2, limit: 10, nextCursor: null, hasMore: false } });
    await listPromise;

    const detailPromise = repo.getUserDetail('user/001');
    httpMock.expectOne(`${baseUrl}/users/user%2F001`).flush({ uid: 'user/001' });
    await detailPromise;

    const suspendPromise = repo.suspendUser('user_1', {
      suspensionCategory: 'TOS_VIOLATION',
      subscriptionAction: 'cancel_at_period_end',
    });
    const sReq = httpMock.expectOne(`${baseUrl}/users/user_1/suspend`);
    expect(sReq.request.method).toBe('POST');
    sReq.flush({ uid: 'user_1', status: 'SUSPENDED' });
    await suspendPromise;

    const unsuspendPromise = repo.unsuspendUser('user_1', { confirmDisputeOverride: true });
    const uReq = httpMock.expectOne(`${baseUrl}/users/user_1/unsuspend`);
    expect(uReq.request.method).toBe('POST');
    uReq.flush({ uid: 'user_1', status: 'ACTIVE' });
    await unsuspendPromise;
  });

  it('calls announcement CRUD endpoints', async () => {
    const listP = repo.listAnnouncements(1, 20);
    const listReq = httpMock.expectOne((req) => req.url === `${baseUrl}/announcements`);
    expect(listReq.request.params.get('page')).toBe('1');
    expect(listReq.request.params.get('limit')).toBe('20');
    listReq.flush({ data: [], meta: { totalItems: 0, totalPages: 1, currentPage: 1, limit: 20, nextCursor: null, hasMore: false } });
    await listP;

    const createPayload = {
      sourceLocale: 'en' as const,
      translations: {
        en: { title: 'Title', content: 'Body' },
      },
      severity: 'INFO' as const,
      targetAudience: 'ALL' as const,
      isPublished: true,
    };
    const createP = repo.createAnnouncement(createPayload);
    const cReq = httpMock.expectOne(`${baseUrl}/announcements`);
    expect(cReq.request.method).toBe('POST');
    expect(cReq.request.body).toEqual(createPayload);
    cReq.flush({ id: 'ann_1', ...createPayload, publishedAt: '2026-12-27T00:00:00.000Z', createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z' });
    await createP;

    const translatePayload = {
      sourceLocale: 'en' as const,
      title: 'Title',
      content: 'Body',
      targetLocales: ['ja' as const, 'de' as const],
    };
    const translateP = repo.translateAnnouncement(translatePayload);
    const tReq = httpMock.expectOne(`${baseUrl}/announcements/translate`);
    expect(tReq.request.method).toBe('POST');
    expect(tReq.request.body).toEqual(translatePayload);
    const translateResp = {
      sourceLocale: 'en' as const,
      translations: { ja: { title: 'タイトル', content: '本文' } },
    };
    tReq.flush(translateResp);
    expect(await translateP).toEqual(translateResp);

    const updatePayload = {
      sourceLocale: 'en' as const,
      translations: { en: { title: 'Updated', content: 'Body' } },
      targetAudience: 'EXISTING_ONLY' as const,
    };
    const updateP = repo.updateAnnouncement('ann_1', updatePayload);
    const pReq = httpMock.expectOne(`${baseUrl}/announcements/ann_1`);
    expect(pReq.request.method).toBe('PATCH');
    expect(pReq.request.body).toEqual(updatePayload);
    pReq.flush({
      id: 'ann_1',
      ...updatePayload,
      severity: 'INFO',
      isPublished: true,
      publishedAt: '2026-12-27T00:00:00.000Z',
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
    });
    expect((await updateP).translations.en?.title).toBe('Updated');

    const deleteP = repo.deleteAnnouncement('ann_1');
    const dReq = httpMock.expectOne(`${baseUrl}/announcements/ann_1`);
    expect(dReq.request.method).toBe('DELETE');
    dReq.flush(null);
    await deleteP;
  });

  it('maps HTTP error statuses into typed LoungeAdminError instances', async () => {
    const cases: readonly (readonly [number, string])[] = [
      [429, 'RATE_LIMITED'],
      [503, 'SERVICE_UNAVAILABLE'],
      [504, 'TIMEOUT'],
      [500, 'UNKNOWN'],
    ];
    for (const [status, expectedCode] of cases) {
      const promise = repo.translateAnnouncement({
        sourceLocale: 'en',
        title: 'Title',
        content: 'Body',
        targetLocales: ['ja'],
      });
      const req = httpMock.expectOne(`${baseUrl}/announcements/translate`);
      req.flush({ error: 'failure' }, { status, statusText: 'Error' });
      await expect(promise).rejects.toMatchObject({
        name: LoungeAdminError.name,
        statusCode: status,
        code: expectedCode,
      });
    }
  });
});
