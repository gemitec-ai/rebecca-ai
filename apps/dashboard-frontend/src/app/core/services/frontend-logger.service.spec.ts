import { TestBed } from '@angular/core/testing';
import {
  FRONTEND_LOG_SINK,
  FRONTEND_LOGGER_PRODUCTION,
  FrontendLoggerService,
  type FrontendLogSink,
} from './frontend-logger.service';

function createFakeSink(): jest.Mocked<FrontendLogSink> {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

describe('FrontendLoggerService', () => {
  it('emits all four severity levels with formatted scope prefix in non-production mode', () => {
    const sink = createFakeSink();
    TestBed.configureTestingModule({
      providers: [
        { provide: FRONTEND_LOG_SINK, useValue: sink },
        { provide: FRONTEND_LOGGER_PRODUCTION, useValue: false },
      ],
    });
    const logger = TestBed.inject(FrontendLoggerService);
    const err = new Error('network down');

    logger.debug('TestScope', 'debug detail', { step: 1 });
    logger.info('TestScope', 'info ready');
    logger.warn('TestScope', 'warn retry', { attempt: 2 });
    logger.error('TestScope', 'fatal failure', err);

    expect(sink.debug).toHaveBeenCalledWith('[DEBUG][TestScope] debug detail', { step: 1 });
    expect(sink.info).toHaveBeenCalledWith('[INFO][TestScope] info ready');
    expect(sink.warn).toHaveBeenCalledWith('[WARN][TestScope] warn retry', { attempt: 2 });
    expect(sink.error).toHaveBeenCalledWith('[ERROR][TestScope] fatal failure', err);
  });

  it('suppresses DEBUG and INFO while keeping WARN and ERROR active in production mode', () => {
    const sink = createFakeSink();
    TestBed.configureTestingModule({
      providers: [
        { provide: FRONTEND_LOG_SINK, useValue: sink },
        { provide: FRONTEND_LOGGER_PRODUCTION, useValue: true },
      ],
    });
    const logger = TestBed.inject(FrontendLoggerService);

    logger.debug('ProdScope', 'hidden debug');
    logger.info('ProdScope', 'hidden info');
    logger.warn('ProdScope', 'visible warn');
    logger.error('ProdScope', 'visible error');

    expect(sink.debug).not.toHaveBeenCalled();
    expect(sink.info).not.toHaveBeenCalled();
    expect(sink.warn).toHaveBeenCalledWith('[WARN][ProdScope] visible warn');
    expect(sink.error).toHaveBeenCalledWith('[ERROR][ProdScope] visible error');
  });

  it('sanitizes CR/LF characters and forwards falsy non-undefined detail values verbatim', () => {
    const sink = createFakeSink();
    TestBed.configureTestingModule({
      providers: [
        { provide: FRONTEND_LOG_SINK, useValue: sink },
        { provide: FRONTEND_LOGGER_PRODUCTION, useValue: false },
      ],
    });
    const logger = TestBed.inject(FrontendLoggerService);

    logger.debug('Scope\r\nOne', 'Line1\nLine2\r\nLine3', 0);
    logger.info('Scope', 'Boolean detail', false);
    logger.warn('Scope', 'Empty string detail', '');
    logger.error('Scope', 'Null detail', null);
    logger.warn('Scope', 'Omitted detail');

    expect(sink.debug).toHaveBeenCalledWith('[DEBUG][Scope One] Line1 Line2 Line3', 0);
    expect(sink.info).toHaveBeenCalledWith('[INFO][Scope] Boolean detail', false);
    expect(sink.warn).toHaveBeenCalledWith('[WARN][Scope] Empty string detail', '');
    expect(sink.error).toHaveBeenCalledWith('[ERROR][Scope] Null detail', null);
    expect(sink.warn).toHaveBeenLastCalledWith('[WARN][Scope] Omitted detail');
    expect(sink.warn.mock.calls[1]).toHaveLength(1);
  });

  it('resolves default root tokens cleanly without extra TestBed providers', () => {
    TestBed.configureTestingModule({});
    const logger = TestBed.inject(FrontendLoggerService);
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      logger.warn('DefaultSink', 'hello');
      expect(consoleWarnSpy).toHaveBeenCalledWith('[WARN][DefaultSink] hello');
    } finally {
      consoleWarnSpy.mockRestore();
    }
  });
});
