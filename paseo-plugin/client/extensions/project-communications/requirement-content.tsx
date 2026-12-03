import { Text, View } from 'react-native';
import type { TopicsClient } from '../../use-topics';
import {
  requirementAssetSelectable,
  requirementMaterialHeader,
  type SelectedRequirement,
  type RequirementDetail,
  type RequirementSelection,
} from '../../../shared/extensions/project-communications/requirements';
import { Label, useColors } from './ui';
import { TopicAsset, TopicAssetGrid, TopicMaterial, topicTypography } from './topic-ui';

export function RequirementContent({
  client,
  record,
  selection,
  locked = false,
  onPart,
}: {
  client: TopicsClient;
  record: RequirementDetail;
  selection?: RequirementSelection;
  locked?: boolean;
  onPart?(part: string): void;
}) {
  const c = useColors(),
    chars = Array.from(record.description);
  const images = record.assets.filter((asset) => asset.offset !== undefined).sort((a, b) => a.offset! - b.offset!);
  let offset = 0;
  const body = (
    <View style={{ gap: 8 }}>
      {images.map((asset) => {
        const end = Math.min(chars.length, Math.max(offset, asset.offset!)),
          text = chars.slice(offset, end).join('');
        offset = end;
        return (
          <View key={asset.id} style={{ gap: 7 }}>
            {text ? (
              <Text selectable style={[topicTypography.body, { color: c.foreground }]}>
                {text}
              </Text>
            ) : null}
            <TopicAsset
              {...{ client }}
              requirement={record}
              asset={{ ...asset, kind: 'image' }}
              checked={Boolean(selection?.assets.includes(asset.id))}
              disabled={locked || !onPart || !requirementAssetSelectable(asset)}
              onToggle={() => onPart?.(asset.id)}
            />
          </View>
        );
      })}
      {chars.slice(offset).join('') ? (
        <Text selectable style={[topicTypography.body, { color: c.foreground }]}>
          {chars.slice(offset).join('')}
        </Text>
      ) : null}
    </View>
  );
  return (
    <View style={{ gap: 8 }}>
      <Label
        muted
      >{`原表状态：${record.effectiveStatus}${record.status ? '' : '（未填写）'}${record.priority ? ' · 优先级：' + record.priority : ''}`}</Label>
      {onPart ? (
        <TopicMaterial
          label="选择需求说明"
          header={<Label muted>需求说明</Label>}
          selected={Boolean(selection?.body)}
          disabled={locked || record.descriptionState !== 'ready' || !record.description.trim()}
          onSelect={() => onPart('body')}
        >
          {body}
        </TopicMaterial>
      ) : (
        body
      )}
      {record.descriptionState !== 'ready' ? (
        <Label warning>说明未完整读取，暂不能选择文字；请在档案服务核对富文本字段配置</Label>
      ) : null}
      <TopicAssetGrid inset={false}>
        {record.assets
          .filter((asset) => asset.offset === undefined)
          .map((asset) => (
            <TopicAsset
              key={asset.id}
              {...{ client, asset }}
              requirement={record}
              checked={Boolean(selection?.assets.includes(asset.id))}
              disabled={locked || !onPart || !requirementAssetSelectable(asset)}
              onToggle={() => onPart?.(asset.id)}
            />
          ))}
      </TopicAssetGrid>
    </View>
  );
}

export function RequirementSelectedMaterial({ client, item }: { client: TopicsClient; item: SelectedRequirement }) {
  const { requirement, selection } = item;
  return (
    <View style={{ gap: 8 }}>
      <Label>{requirementMaterialHeader(requirement)}</Label>
      <RequirementContent
        client={client}
        record={{
          ...requirement,
          description: selection.body ? requirement.description : '',
          assets: requirement.assets.filter((asset) => selection.assets.includes(asset.id)),
        }}
        selection={selection}
        locked
      />
    </View>
  );
}
