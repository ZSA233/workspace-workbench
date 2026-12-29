import {ImageLightbox} from '../../components/image-lightbox';
import { useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, Text, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { openExternalUrl } from '@getpaseo/plugin/client';
import { ScrollView } from '../../native-components';
import type { TopicsClient } from '../../use-topics';
import {
  requirementAssetSelectable,
  requirementRef,
  requirementMaterialHeader,
  requirementMaterialStatus,
  type SelectedRequirement,
  type RequirementDetail,
  type RequirementSelection,
  type ContextMessage,
  type RequirementAsset,
  type RequirementOriginal,
} from '../../../shared/extensions/project-communications/requirements';
import { assetIsImage, assetIsVideo, topicTime } from '../../../shared/extensions/project-communications/topics';
import { Dialog, Label, Row, Section, useColors, Button } from './ui';
import { RequirementFile, requirementFileName } from './requirement-file';
import { TopicAsset, TopicAssetGrid, TopicMaterial, topicTypography, TopicIcon, Check, topicError } from './topic-ui';

// Preserve the original text, including on copy. Only DingTalk document
// links can open the host browser, and only on an explicit press.
const documentLink =
  /(https:\/\/alidocs\.dingtalk\.com\/i\/nodes\/[a-zA-Z0-9_-]{1,128}\/?(?:[?#][a-zA-Z0-9_%&=+?#.\/-]+)?)/g;
function DocumentText({ text }: { text: string }) {
  const c = useColors();
  const [failed, setFailed] = useState(false);
  return (
    <>
      {text.split(documentLink).map((part, index) =>
        index % 2 ? (
          <Text
            key={index}
            accessibilityRole="link"
            style={{ color: c.accent, textDecorationLine: 'underline' }}
            onPress={() =>
              void openExternalUrl(part).then(
                () => setFailed(false),
                () => setFailed(true),
              )
            }
          >
            {part}
          </Text>
        ) : (
          part
        ),
      )}
      {failed ? <Text style={{ color: c.statusWarning }}> 无法打开文档，请复制链接</Text> : null}
    </>
  );
}

function pictureKey(client: TopicsClient, record: RequirementDetail, picture: RequirementAsset) {
  const snapshot = picture.messageKey ? record.materialId : (record.tableMaterialId ?? record.materialId);
  return ['archive-image', client.scopeKey, snapshot, picture.id];
}

function Gallery({
  client,
  record,
  pictures,
  initial,
  close,
}: {
  client: TopicsClient;
  record: RequirementDetail;
  pictures: RequirementAsset[];
  initial: number;
  close: () => void;
}) {
  const [index, setIndex] = useState(initial),
    [failed, setFailed] = useState(''),
    [zoom, setZoom] = useState(1),
    [width, setWidth] = useState(280);
  const picture = pictures[index];
  const view = useQuery({
    queryKey: pictureKey(client, record, picture),
    retry: false,
    queryFn: () =>
      client.call<RequirementOriginal>({
        action: 'requirements.asset',
        ...requirementRef(record),
        materialId: record.materialId,
        body: false,
        assets: [],
        assetId: picture.id,
      }),
    staleTime: Infinity,
    gcTime: 60000,
    refetchOnWindowFocus: false,
  });
  const go = (i: number) => {
    setIndex(i);
    setZoom(1);
  };
  const name = requirementFileName(picture.name, view.data);
  const canZoom = view.data?.preview === 'image' && failed !== picture.id;
  if(Platform.OS==='web' && (canZoom || view.isFetching)){
    return <ImageLightbox id="requirement-gallery" name={name} title={name}
      uri={canZoom&&view.data?'data:'+view.data.mimeType+';base64,'+view.data.base64:undefined}
      index={index} count={pictures.length} onChange={go} onClose={close} onError={()=>setFailed(picture.id)}/>;
  }
  return (
    <Dialog
      title={name}
      id="requirement-gallery"
      onClose={close}
      width={940}
      height={740}
      footer={
        <Row>
          <TopicIcon icon="ChevronLeft" label="上一张" disabled={index === 0} onPress={() => go(index - 1)} />
          <Label>
            {index + 1} / {pictures.length}
          </Label>
          <TopicIcon
            icon="ChevronRight"
            label="下一张"
            disabled={index + 1 >= pictures.length}
            onPress={() => go(index + 1)}
          />
          {canZoom ? (
            <>
              <TopicIcon icon="ZoomOut" label="缩小" disabled={zoom <= 1} onPress={() => setZoom(zoom - 0.5)} />
              <Button variant="ghost" onPress={() => setZoom(1)}>
                {Math.round(zoom * 100)}%
              </Button>
              <TopicIcon icon="ZoomIn" label="放大" disabled={zoom >= 4} onPress={() => setZoom(zoom + 0.5)} />
            </>
          ) : null}
        </Row>
      }
    >
      <View style={{ flex: 1, minHeight: 0 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {view.data && canZoom ? (
          <ScrollView key={index} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
            <ScrollView horizontal contentContainerStyle={{ flexGrow: 1, alignItems: 'center' }}>
              <Pressable accessibilityLabel="切换原图缩放" onPress={() => setZoom(zoom === 1 ? 2 : 1)}>
                <Image
                  accessibilityLabel={name}
                  onError={() => setFailed(picture.id)}
                  source={{ uri: 'data:' + view.data.mimeType + ';base64,' + view.data.base64 }}
                  resizeMode="contain"
                  style={{ width: width * zoom, height: Math.min(590, Math.max(300, width * 0.8)) * zoom }}
                />
              </Pressable>
            </ScrollView>
          </ScrollView>
        ) : view.error || view.data ? (
          <ScrollView contentContainerStyle={{ padding: 16 }}>
            <RequirementFile
              source={record.source}
              name={name}
              data={view.data}
              message={view.error ? topicError(view.error.message) : undefined}
            />
          </ScrollView>
        ) : (
          <ActivityIndicator />
        )}
      </View>
    </Dialog>
  );
}
export function RequirementContent({
  client,
  record,
  selection,
  locked = false,
  onPart,
  onContext,
}: {
  client: TopicsClient;
  record: RequirementDetail;
  selection?: RequirementSelection;
  locked?: boolean;
  onPart?(part: string): void;
  onContext?(message: ContextMessage): void;
}) {
  const c = useColors(),
    cache = useQueryClient(),
    [gallery, setGallery] = useState<{ pictures: RequirementAsset[]; initial: number }>(),
    [width, setWidth] = useState(240);
  const inspect = (picture: RequirementAsset) => {
    const pictures = record.assets.filter((asset) => {
      if (!requirementAssetSelectable(asset)) return false;
      const original = cache.getQueryData<RequirementOriginal>(pictureKey(client, record, asset));
      return asset.id === picture.id || (original ? original.preview === 'image' : assetIsImage(asset));
    });
    const initial = pictures.findIndex((asset) => asset.id === picture.id);
    if (initial >= 0) setGallery({ pictures, initial });
  };
  const media = (asset: RequirementAsset, wide = false) => (
    <TopicAsset
      key={pictureKey(client, record, asset).join(':')}
      {...{ client, asset }}
      requirement={record}
      tileWidth={Math.min(wide ? 420 : 160, Math.max(74, width - 46))}
      onInspect={() => inspect(asset)}
      checked={Boolean(selection?.assets.includes(asset.id))}
      disabled={locked || !onPart || !requirementAssetSelectable(asset)}
      onToggle={() => onPart?.(asset.id)}
    />
  );
  const text = Array.from(record.description);
  const inline = record.assets
    .filter((asset) => !asset.contextId && asset.offset !== undefined)
    .sort((a, b) => a.offset! - b.offset!);
  let offset = 0;
  const body = (
    <View style={{ gap: 8 }}>
      {inline.map((asset) => {
        const end = Math.min(text.length, Math.max(offset, asset.offset!)),
          line = text.slice(offset, end).join('');
        offset = end;
        return (
          <View key={asset.id} style={{ gap: 8 }}>
            {line ? (
              <Text style={[topicTypography.body, { color: c.foreground }]} selectable>
                <DocumentText text={line} />
              </Text>
            ) : null}
            {media(asset, true)}
          </View>
        );
      })}
      {text.slice(offset).length ? (
        <Text selectable style={[topicTypography.body, { color: c.foreground }]}>
          <DocumentText text={text.slice(offset).join('')} />
        </Text>
      ) : null}
      {record.notes?.trim() || record.notesReadOnly ? (
        <View testID={'requirement-notes-' + record.id}
          style={{ gap: 7, marginTop: 4, borderLeftWidth: 3, borderColor: c.accent, padding: 12, borderRadius: 6, backgroundColor: c.surface2 }}>
          <Label strong>需求补充</Label>
          {record.notes?.trim() ? (
            <Text selectable style={[topicTypography.body, { color: c.foreground }]}>
              <DocumentText text={record.notes} />
            </Text>
          ) : null}
          {record.notesReadOnly ? <Label warning>补充含暂不支持的格式，请核对原表。</Label> : null}
        </View>
      ) : null}
    </View>
  );
  const files = record.assets.filter((asset) => !asset.contextId && asset.offset === undefined);
  const shown = new Set<string>();
  return (
    <View style={{ gap: 12 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {onPart ? (
        <TopicMaterial
          label="选择需求说明"
          header={<Label strong>需求说明</Label>}
          selected={Boolean(selection?.body)}
          disabled={locked || record.descriptionState !== 'ready' || !record.description.trim()}
          onSelect={() => onPart('body')}
        >
          {body}
        </TopicMaterial>
      ) : (
        body
      )}
      {record.descriptionState !== 'ready' ? <Label warning>说明未完整读取，请核对原表字段。</Label> : null}
      {files.length ? (
        <TopicAssetGrid inset={false}>
          {files.map((asset) => media(asset, assetIsImage(asset) || assetIsVideo(asset)))}
        </TopicAssetGrid>
      ) : null}
      {record.contextError ? (
        <Label warning>{record.messages?.length ? '部分登记原话暂时无法读取。' : '暂时无法读取登记时的原话。'}</Label>
      ) : null}
      {record.messages?.length ? (
        <Section title="登记原话">
          {record.messages.map((m) => {
            const direct = m.origin === 'direct';
            const group = client.directory?.channels.find(
              (g) => g.sourceId === m.sourceId && g.channelId === m.channelId,
            );
            const first = !shown.has(m.contextId);
            shown.add(m.contextId);
            const originals = record.assets.filter((a) => a.messageKey === m.key);
            const linked = record.assets.filter((a) => m.linkedAssetIds?.includes(a.id));
            return (
              <View key={m.key} style={{ gap: 6 }}>
                {first ? (
                  <Row>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Label muted>{direct ? '机器人单聊' : group?.name || m.channelId} · 登记时</Label>
                    </View>
                    {!direct && onContext ? (
                      <Button variant="link" onPress={() => onContext(m)}>
                        查看前后消息
                      </Button>
                    ) : null}
                  </Row>
                ) : null}
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6, paddingVertical: 4 }}>
                  {onPart ? (
                    <Check
                      label={'选择原话 ' + m.sender}
                      checked={Boolean(selection?.messages?.includes(m.key))}
                      disabled={locked || !m.text.trim()}
                      onPress={() => onPart('message:' + m.key)}
                    />
                  ) : null}
                  <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                    <Row>
                      <Label strong>{m.sender}</Label>
                      <Label muted>{topicTime(m.createdAt)}</Label>
                    </Row>
                    {m.text ? (
                      <Label>
                        <DocumentText text={m.text} />
                      </Label>
                    ) : null}
                    {linked.length ? <Label muted>已关联附件 · {linked.map((a) => a.name).join('、')}</Label> : null}
                    {originals.map((a) => media(a, true))}
                  </View>
                </View>
              </View>
            );
          })}
        </Section>
      ) : null}
      {gallery ? <Gallery client={client} record={record} {...gallery} close={() => setGallery(undefined)} /> : null}
    </View>
  );
}
export function RequirementSelectedMaterial({
  client,
  item,
  includeMessages = true,
}: {
  client: TopicsClient;
  item: SelectedRequirement;
  includeMessages?: boolean;
}) {
  const { requirement, selection } = item;
  const assets = requirement.assets.filter((a) => selection.assets.includes(a.id));
  return (
    <View style={{ gap: 8 }}>
      <Label muted>{requirementMaterialHeader(requirement)}</Label>
      <Label>{requirementMaterialStatus(requirement)}</Label>
      <RequirementContent
        {...{ client, selection }}
        locked
        record={{
          ...requirement,
          description: selection.body ? (selection.editedText ?? requirement.description) : '',
          notes: selection.body && selection.editedText === undefined ? requirement.notes : undefined,
          messages: includeMessages
            ? requirement.messages
                ?.filter((m) => selection.messages?.includes(m.key) || assets.some((a) => a.messageKey === m.key))
                .map((m) => ({
                  ...m,
                  text: selection.messages?.includes(m.key) ? (selection.messageEdits?.[m.key] ?? m.text) : '',
                }))
            : [],
          assets: assets.map((a) => ({
            ...a,
            offset: selection.editedText !== undefined ? undefined : a.offset,
            ...(!includeMessages ? { contextId: undefined } : {}),
          })),
        }}
      />
    </View>
  );
}
