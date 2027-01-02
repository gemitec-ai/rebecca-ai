import { stripLeakedInternalReplyMetadata } from '../../src/features/sessions/domain/loungeReplySanitizer.helpers';

describe('stripLeakedInternalReplyMetadata', () => {
  it('returns clean Japanese and English replies unchanged with stripped=false', () => {
    expect(stripLeakedInternalReplyMetadata('今日はいい天気だね！散歩でも行こうよ。')).toEqual({
      text: '今日はいい天気だね！散歩でも行こうよ。',
      stripped: false,
    });
    expect(stripLeakedInternalReplyMetadata('Ready for a cozy coffee break?')).toEqual({
      text: 'Ready for a cozy coffee break?',
      stripped: false,
    });
    expect(stripLeakedInternalReplyMetadata('')).toEqual({
      text: '',
      stripped: false,
    });
    expect(stripLeakedInternalReplyMetadata('   ')).toEqual({
      text: '',
      stripped: false,
    });
    expect(stripLeakedInternalReplyMetadata('【お知らせ】今日も元気に行こう [note]')).toEqual({
      text: '【お知らせ】今日も元気に行こう [note]',
      stripped: false,
    });
    expect(
      stripLeakedInternalReplyMetadata('さっきの【発話】って言葉おもしろいね'),
    ).toEqual({
      text: 'さっきの【発話】って言葉おもしろいね',
      stripped: false,
    });
  });

  it('strips trailing leaked illustration metadata blocks in Japanese and English', () => {
    expect(
      stripLeakedInternalReplyMetadata('ほら、似合うでしょ？\n【表示したイラスト】 春の桜カフェで微笑む'),
    ).toEqual({
      text: 'ほら、似合うでしょ？',
      stripped: true,
    });

    expect(
      stripLeakedInternalReplyMetadata('ほら、似合うでしょ？\n【表示したイラスト】春の桜カフェで微笑む'),
    ).toEqual({
      text: 'ほら、似合うでしょ？',
      stripped: true,
    });

    expect(
      stripLeakedInternalReplyMetadata('ほら、見て！\n【表示したイラスト】: コロン付きキャプション'),
    ).toEqual({
      text: 'ほら、見て！',
      stripped: true,
    });

    expect(
      stripLeakedInternalReplyMetadata(
        'Check this out!\r\n  【表示したイラスト】 夕暮れの屋上ショット\n追加のキャプション行',
      ),
    ).toEqual({
      text: 'Check this out!',
      stripped: true,
    });

    expect(
      stripLeakedInternalReplyMetadata('Here you go!\n[Displayed Illustration] Sunset rooftop portrait'),
    ).toEqual({
      text: 'Here you go!',
      stripped: true,
    });

    expect(
      stripLeakedInternalReplyMetadata(
        'Here you go!\n[displayed illustration]: Duplicate [Displayed Illustration] second',
      ),
    ).toEqual({
      text: 'Here you go!',
      stripped: true,
    });

    expect(
      stripLeakedInternalReplyMetadata('Inline leak 【表示したイラスト】 raw caption'),
    ).toEqual({
      text: 'Inline leak',
      stripped: true,
    });
  });

  it('returns empty text when reply contains only an illustration metadata block', () => {
    expect(stripLeakedInternalReplyMetadata('【表示したイラスト】 raw caption only')).toEqual({
      text: '',
      stripped: true,
    });
    expect(stripLeakedInternalReplyMetadata('[Displayed Illustration] raw caption only')).toEqual({
      text: '',
      stripped: true,
    });
  });

  it('extracts spoken reply across thought, illustration-before-spoken, and duplicate spoken orderings', () => {
    expect(
      stripLeakedInternalReplyMetadata(
        '【思考・本音】甘えてくれて嬉しい\n【発話】おかえり、待ってたよ！',
      ),
    ).toEqual({
      text: 'おかえり、待ってたよ！',
      stripped: true,
    });

    expect(
      stripLeakedInternalReplyMetadata(
        '[inner thought] Happy to chat\n[spoken reply] Welcome back!',
      ),
    ).toEqual({
      text: 'Welcome back!',
      stripped: true,
    });

    expect(
      stripLeakedInternalReplyMetadata(
        '【思考・本音】考え中\n【発話】下書き\n【発話】\u3000：これが本番の発話だよ！\n【表示したイラスト】 secret caption',
      ),
    ).toEqual({
      text: 'これが本番の発話だよ！',
      stripped: true,
    });

    expect(
      stripLeakedInternalReplyMetadata(
        '【表示したイラスト】先行キャプション\n【発話】こっちが発話だよ！',
      ),
    ).toEqual({
      text: 'こっちが発話だよ！',
      stripped: true,
    });

    expect(
      stripLeakedInternalReplyMetadata(
        '【思考・本音】内部思考\n【表示したイラスト】先行キャプション\n【発話】1行目\n2行目',
      ),
    ).toEqual({
      text: '1行目\n2行目',
      stripped: true,
    });

    expect(
      stripLeakedInternalReplyMetadata('【発話】下書き\n【発話】確定返答'),
    ).toEqual({
      text: '確定返答',
      stripped: true,
    });
  });

  it('strips leading spoken-reply prefixes when no thought marker is present', () => {
    expect(stripLeakedInternalReplyMetadata('【発話】おはよう！')).toEqual({
      text: 'おはよう！',
      stripped: true,
    });
    expect(stripLeakedInternalReplyMetadata('[Spoken Reply]: Good morning!')).toEqual({
      text: 'Good morning!',
      stripped: true,
    });
  });

  it('truncates thought-only and trailing-thought replies including after spoken markers', () => {
    expect(stripLeakedInternalReplyMetadata('【思考・本音】これは内部思考だけ')).toEqual({
      text: '',
      stripped: true,
    });
    expect(stripLeakedInternalReplyMetadata('[Inner Thought] internal monologue only')).toEqual({
      text: '',
      stripped: true,
    });
    expect(
      stripLeakedInternalReplyMetadata('表の返答だよ。\n【思考・本音】ここから内部思考'),
    ).toEqual({
      text: '表の返答だよ。',
      stripped: true,
    });
    expect(
      stripLeakedInternalReplyMetadata('【発話】Hello!\n【思考・本音】Oops internal thought'),
    ).toEqual({
      text: 'Hello!',
      stripped: true,
    });
    expect(
      stripLeakedInternalReplyMetadata(
        '【思考・本音】t1\n【発話】Draft\n【思考・本音】Leaked post-spoken thought',
      ),
    ).toEqual({
      text: 'Draft',
      stripped: true,
    });
  });
});
