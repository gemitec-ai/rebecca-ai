import {
  isLocalLoopbackWindowOrigin,
  isSameTrustedOrigin,
} from './trusted-origin.utils';

describe('trusted-origin.utils', () => {
  const originalOriginApi = (globalThis as { Origin?: unknown }).Origin;

  afterEach(() => {
    if (originalOriginApi === undefined) {
      delete (globalThis as { Origin?: unknown }).Origin;
    } else {
      Object.defineProperty(globalThis, 'Origin', {
        value: originalOriginApi,
        configurable: true,
        writable: true,
      });
    }
  });

  describe('isSameTrustedOrigin (URL fallback)', () => {
    beforeEach(() => {
      delete (globalThis as { Origin?: unknown }).Origin;
    });

    it.each([
      ['https://lounge.example.com/a', 'https://lounge.example.com/b', true],
      ['http://localhost:4300/api', 'http://localhost:4300', true],
      ['https://evil.example/a', 'https://lounge.example.com', false],
      ['http://lounge.example.com/a', 'https://lounge.example.com', false],
      ['javascript:alert(1)', 'https://lounge.example.com', false],
      ['not-a-url', 'https://lounge.example.com', false],
    ])('evaluates (%s, %s) -> %s', (candidate, trusted, expected) => {
      expect(isSameTrustedOrigin(candidate, trusted)).toBe(expected);
    });
  });

  describe('isSameTrustedOrigin (native Origin.from)', () => {
    it('delegates to Origin.from and rejects opaque or throwing origins', () => {
      const mockOrigin = function MockOrigin(): void {
        // Intentional constructor-shaped mock matching globalThis.Origin
      } as unknown as {
        from: (value: string) => {
          opaque: boolean;
          isSameOrigin: (other: { origin: string }) => boolean;
          origin: string;
        };
      };
      mockOrigin.from = (value: string) => {
        if (value.includes('invalid')) {
          throw new Error('Malformed origin');
        }
        const parsed = new URL(value);
        return {
          opaque: value.includes('opaque'),
          isSameOrigin: (other: { origin: string }) => parsed.origin === other.origin,
          origin: parsed.origin,
        };
      };

      Object.defineProperty(globalThis, 'Origin', {
        value: mockOrigin,
        configurable: true,
        writable: true,
      });

      expect(isSameTrustedOrigin('https://lounge.example.com/x', 'https://lounge.example.com')).toBe(
        true,
      );
      expect(
        isSameTrustedOrigin('https://lounge.example.com/opaque', 'https://lounge.example.com'),
      ).toBe(false);
      expect(
        isSameTrustedOrigin('https://lounge.example.com/invalid', 'https://lounge.example.com'),
      ).toBe(false);
    });
  });

  describe('isLocalLoopbackWindowOrigin', () => {
    it('returns true for default http://localhost JSDOM test origin', () => {
      expect(isLocalLoopbackWindowOrigin()).toBe(true);
    });
  });
});
