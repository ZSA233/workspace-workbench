import { useState } from 'react';
import { View } from 'react-native';
import type {
  NoticeOptions,
  NoticeCardInput,
  NoticePreview,
} from '../../../shared/extensions/project-communications/project-resources';
import { Button, Field, Label, useColors } from './ui';
import { Check } from './topic-ui';

export function CardOptions({
  options,
  value,
  change,
  picking,
  pick,
}: {
  options: NoticeOptions;
  value: NoticeCardInput;
  change: (v: NoticeCardInput) => void;
  picking: boolean;
  pick: (on: boolean) => void;
}) {
  const c = useColors();
  const [search, setSearch] = useState('');
  const quote = options.quotes.find((q) => q.id === value.quoteId);
  const members = options.members.filter((m) => !options.defaults.includes(m.id) && m.name.includes(search.trim()));
  const toggle = (id: string) =>
    change({
      ...value,
      mentionIds: value.mentionIds.includes(id) ? value.mentionIds.filter((x) => x !== id) : [...value.mentionIds, id],
    });
  return (
    <View style={{ gap: 9 }} testID="notice-card-options">
      <Check
        label="仅发卡片"
        caption="仅发卡片，不引用、不提醒"
        checked={Boolean(value.cardOnly)}
        onPress={() => {
          pick(false);
          change({
            ...value,
            cardOnly: !value.cardOnly,
            quoteId: value.cardOnly ? options.quotes[0]?.id : undefined,
            mentionIds: [],
          });
        }}
      />
      {value.cardOnly ? (
        <Label muted>只发一张可订阅的需求卡片，不发送额外短回复。</Label>
      ) : (
        <>
          {options.quotes.length ? (
            <View style={{ gap: 6 }}>
              <Check
                checked={!!quote}
                label="引用原消息"
                caption="引用原消息"
                onPress={() => change({ ...value, quoteId: quote ? undefined : options.quotes[0].id })}
              />
              {quote ? (
                <View
                  style={{
                    padding: 10,
                    gap: 5,
                    borderLeftWidth: 3,
                    borderColor: c.accent,
                    backgroundColor: c.surface2,
                    borderRadius: 6,
                  }}
                >
                  <Label strong>
                    {quote.name} · {quote.id === options.quotes[0].id ? '提出人' : '登记人'}
                  </Label>
                  <Label lines={3}>{quote.excerpt}</Label>
                  {quote.images ? <Label muted>关联附件 {quote.images} 件</Label> : null}
                  {options.quotes
                    .filter((q) => q.id !== quote.id)
                    .map((q) => (
                      <Button variant="link" key={q.id} onPress={() => change({ ...value, quoteId: q.id })}>
                        改为引用 {q.name}
                      </Button>
                    ))}
                </View>
              ) : null}
            </View>
          ) : (
            <Label warning>没有可核验的同群原消息，本次不引用。</Label>
          )}
          <Label strong>通知成员</Label>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {[...options.defaults, ...value.mentionIds].map((id) => {
              const name = options.members.find((m) => m.id === id)?.name;
              return options.defaults.includes(id) ? (
                <View key={id} style={{ backgroundColor: c.surface2, padding: 7, borderRadius: 6 }}>
                  <Label>
                    @{name} · {id === options.author ? '提出人' : '订阅'}
                  </Label>
                </View>
              ) : (
                <Button key={id} onPress={() => toggle(id)}>
                  @{name} ×
                </Button>
              );
            })}
            <Button label="添加提醒成员" onPress={() => pick(!picking)}>
              ＋
            </Button>
          </View>
          {picking ? (
            <View style={{ gap: 6 }}>
              <Field label="搜索群成员" value={search} onChange={setSearch} />
              <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                {members.slice(0, 24).map((m) => (
                  <Button
                    key={m.id}
                    active={value.mentionIds.includes(m.id)}
                    disabled={
                      !value.mentionIds.includes(m.id) && options.defaults.length + value.mentionIds.length >= 50
                    }
                    onPress={() => toggle(m.id)}
                  >
                    {m.name}
                    {options.members.some((o) => o.id !== m.id && o.name === m.name) ? ' · ' + m.id.slice(-6) : ''}
                  </Button>
                ))}
              </View>
              <Button onPress={() => pick(false)}>完成选择</Button>
            </View>
          ) : null}
          <Label muted>提出人与订阅人自动带入。添加的成员仅本次提醒。</Label>
        </>
      )}
      <Check
        checked={value.link}
        label="附需求表链接"
        caption="附需求表链接"
        onPress={() => change({ ...value, link: !value.link })}
      />
    </View>
  );
}

export function CardConfirmation({ card }: { card: NonNullable<NoticePreview['card']> }) {
  const c = useColors();
  return (
    <View style={{ gap: 8 }} testID="notice-card-confirm">
      {card.short ? (
        <>
          <Label strong>1 · 群机器人回复</Label>
          {card.quote ? (
            <Label muted>
              引用 {card.quote.name} · {card.quote.excerpt}
            </Label>
          ) : (
            <Label muted>不引用原消息</Label>
          )}
          <Label>{[card.short, ...card.labels.map((n) => '@' + n)].join('　')}</Label>
        </>
      ) : (
        <Label muted>只发送一张卡片，不引用、不提醒。</Label>
      )}
      <View
        style={{
          gap: 8,
          padding: 12,
          borderWidth: 1,
          borderColor: c.border,
          borderRadius: 10,
          backgroundColor: c.surface2,
        }}
      >
        <Label strong>{card.short ? '2 · ' : ''}需求进度卡片</Label>
        <Label>{card.body}</Label>
        <Label muted>发送进度时提醒我　·　取消我的订阅</Label>
      </View>
    </View>
  );
}
