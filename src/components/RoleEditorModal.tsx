import { useEffect, useRef, useState } from 'react';
import { Film, ImagePlus, Sparkles } from 'lucide-react';
import type { ProviderConfig, RoleProfile } from '../types';
import { auraBridge } from '../bridge/auraNative';
import { AURA_DETAILED_DEFAULT_PROMPT, DEFAULT_AURA_ROLE } from '../utils/musePersona';
import { processAvatarImport, resolveRenderableMediaUrl } from '../utils/fileParser';
import { avatarPalette, createAvatarLoop, locateFace, openImage } from '../utils/avatarMotion';
import { SpringModalSheet } from './SpringModalSheet';
import { AvatarCropEditor } from './AvatarCropEditor';
import { AuraAvatar } from './AuraAvatar';
import { AuraSelectField } from './AuraControls';

const videoKey = 'video-bailian';

export function RoleEditorModal({ open, role, providers, filesDirPath, reduceMotion, initial = 'avatar', onSave, onDelete, onClose }: {
  open: boolean; role: RoleProfile | null; providers: ProviderConfig[]; filesDirPath: string; reduceMotion: boolean;
  initial?: 'avatar' | 'persona'; onSave: (role: RoleProfile) => Promise<void>;
  onDelete?: (id: string) => Promise<void>; onClose: () => void;
}) {
  const [profile, setProfile] = useState<RoleProfile>(DEFAULT_AURA_ROLE);
  const [tab, setTab] = useState(initial);
  const [crop, setCrop] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [cloud, setCloud] = useState(false);
  const [secret, setSecret] = useState('');
  const [connected, setConnected] = useState(false);
  const [replaceKey, setReplaceKey] = useState(false);
  const [jobId, setJobId] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mediaInput = useRef<HTMLInputElement>(null);
  const jobKey = 'avatar-video:' + profile.id;
  const jobTime = useRef(0);

  useEffect(() => {
    if (!open) return;
    const now = Date.now();
    setProfile(role ?? { ...DEFAULT_AURA_ROLE, id: 'role_' + now, name: '', tagline: '', createdAt: now, sortOrder: now });
    setTab(initial);
    setBusy(false);
    setNotice('');
    setCloud(false);
    setConfirmDelete(false);
    setSecret('');
    setReplaceKey(false);
    setJobId('');
    let visible = true;
    void auraBridge.getApiKeyInfo(videoKey).then((r) => { if (visible) setConnected(r.hasKey); });
    if (role) void auraBridge.getKv('avatar-video:' + role.id).then((id) => {
      if (visible && id) { jobTime.current = Date.now(); setJobId(id); }
    });
    return () => { visible = false; };
  }, [open, role, initial]);

  useEffect(() => () => { if (crop) URL.revokeObjectURL(crop); }, [crop]);
  useEffect(() => { if (!open) setCrop(''); }, [open]);

  const cover = resolveRenderableMediaUrl(profile.avatarCoverPath || profile.avatarMediaPath, filesDirPath);
  const media = resolveRenderableMediaUrl(profile.avatarMediaPath, filesDirPath);
  const patch = (changes: Partial<RoleProfile>) => setProfile((old) => ({ ...old, ...changes }));
  const work = async (op: () => Promise<void>) => {
    setBusy(true);
    setNotice('');
    try { await op(); }
    catch (e) {
      const message = (e as Error).message;
      if (message.includes('百炼连接验证失败')) { setConnected(false); setReplaceKey(true); }
      setNotice(message);
    }
    finally { setBusy(false); }
  };

  const checkVideo = async (id: string) => {
    const result = await auraBridge.pollAvatar(videoKey, id);
    if (result.relPath) {
      const updated: RoleProfile = { ...profile, avatarType: 'video', avatarMediaPath: result.relPath, updatedAt: Date.now() };
      await onSave(updated);
      setProfile(updated);
      setNotice('已保存云端动效');
      setJobId('');
      await auraBridge.putKv(jobKey, '');
    } else if (['FAILED', 'CANCELED', 'UNKNOWN'].includes(result.status)) {
      setJobId('');
      await auraBridge.putKv(jobKey, '');
      setNotice('这次生成没有完成');
    } else {
      setNotice('正在生成，完成后会保存');
    }
  };

  useEffect(() => {
    if (!open || !jobId || busy) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - jobTime.current > 15 * 60_000) {
        setNotice('生成耗时较长，可稍后查询');
        return;
      }
      void work(() => checkVideo(jobId));
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [open, jobId, busy, profile, notice]);

  const applyImage = async (canvas: HTMLCanvasElement) => {
    await work(async () => {
      const data = canvas.toDataURL('image/webp', 0.85);
      const extension = data.startsWith('data:image/webp') ? '.webp' : '.png';
      const { relPath } = await auraBridge.saveMedia('avatars', crypto.randomUUID() + extension, data);
      const color = avatarPalette(canvas);
      const face = await locateFace(canvas).catch(() => undefined);
      patch({ avatarType: 'image', avatarMediaPath: relPath, avatarCoverPath: relPath, avatarFace: face, avatarColor: color });
      setCrop('');
    });
  };

  const pick = (file: File) => {
    if (file.type.startsWith('video/') || /\.(gif|webm|mp4)$/i.test(file.name)) {
      void work(async () => {
        const result = await processAvatarImport(file);
        const url = resolveRenderableMediaUrl(result.coverPath, filesDirPath);
        const image = await openImage(url).catch(() => undefined);
        patch({ avatarType: result.avatarType, avatarMediaPath: result.mediaPath, avatarCoverPath: result.coverPath,
          avatarFace: undefined, avatarColor: image && avatarPalette(image) });
        if (result.exceededDynamicLimit) setNotice('已使用视频或动图的封面');
      });
    } else {
      setCrop(URL.createObjectURL(file));
    }
  };
  const save = () => void work(async () => {
    await onSave({ ...profile, name: profile.name.trim() || 'Aura', prompt: profile.prompt.trim() || AURA_DETAILED_DEFAULT_PROMPT, updatedAt: Date.now() });
    onClose();
  });

  return <SpringModalSheet open={open} title={crop ? '调整头像' : role ? (tab === 'avatar' ? '形象' : '性格') : '新角色'}
    reduceMotion={reduceMotion} onClose={() => { if (!busy) onClose(); }}>
    {crop ? <AvatarCropEditor src={crop} busy={busy} onCancel={() => setCrop('')} onCrop={applyImage} /> :
      <div className="space-y-4">
        {(!role || initial === 'avatar') && <div className="mx-auto flex w-fit gap-1 rounded-full bg-s2 p-1">
          {(['avatar', 'persona'] as const).map((id) => <button type="button" key={id} aria-pressed={tab === id}
            onClick={() => setTab(id)} className={'min-h-9 rounded-full px-4 text-subhead ' + (tab === id ? 'bg-s1 shadow-sm' : 'text-fg/60')}>
            {id === 'avatar' ? '形象' : '性格'}</button>)}
        </div>}
        {tab === 'avatar' ? <>
          <div className="py-7">
            <AuraAvatar size="panel" state="idle" avatarType={profile.avatarType} mediaUrl={media} coverUrl={cover}
              roleName={profile.name} face={profile.avatarFace} reduceMotion={reduceMotion} />
          </div>
          <input ref={mediaInput} type="file" accept="image/*,video/mp4,video/webm" hidden
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) pick(file); }} />
          <div className="flex flex-wrap justify-center gap-2">
            <button className="aura-secondary inline-flex items-center gap-2" type="button" disabled={busy || !!jobId}
              onClick={() => mediaInput.current?.click()}><ImagePlus size={17} /> 更换头像</button>
            {profile.avatarType !== 'default' && <button className="aura-secondary" type="button" disabled={busy || !!jobId}
              onClick={() => patch({ avatarType: 'default', avatarFace: undefined, avatarColor: undefined, avatarMediaPath: '', avatarCoverPath: '' })}>默认头像</button>}
          </div>
          {cover && (profile.avatarType === 'image' || jobId) && <div className="aura-group divide-y divide-hairline">
            <button type="button" className="aura-row justify-start" disabled={busy || !!jobId}
              onClick={() => void work(async () => {
                const loop = await createAvatarLoop(cover, profile.avatarFace);
                patch({ avatarType: 'video', avatarMediaPath: loop });
              })}><Film size={18} /> 生成本机循环</button>
            {auraBridge.isNative && role && <button type="button" className="aura-row justify-start" disabled={busy}
              onClick={() => {
                if (jobId) { jobTime.current = Date.now(); void work(() => checkVideo(jobId)); }
                else setCloud((value) => !value);
              }}><Sparkles size={18} /> {jobId ? '查看云端进度' : '云端图生视频'}</button>}
          </div>}
          {profile.avatarType === 'video' && cover && !jobId && <button type="button" className="aura-secondary w-full"
            onClick={() => patch({ avatarType: 'image', avatarMediaPath: profile.avatarCoverPath })}>使用静态头像</button>}
          {cloud && !jobId && <div className="aura-card space-y-3">
            <div className="mx-auto grid max-w-[180px] grid-cols-2 gap-2 text-center text-caption text-fg/65">
              {['首帧', '尾帧'].map((label) => <div key={label}><img src={cover} alt={label}
                className="mb-1 aspect-square w-full rounded-md object-cover" />{label}</div>)}
            </div>
            <p className="text-callout">两帧都使用这张头像，图片会发到阿里云百炼。5 秒视频预估 ¥0.50，实际以百炼账单为准。</p>
            {connected && !replaceKey && <button type="button" className="aura-secondary w-full" disabled={busy}
              onClick={() => setReplaceKey(true)}>更换密钥</button>}
            {(!connected || replaceKey) && <input className="aura-field" type="password" aria-label="百炼密钥" placeholder="百炼密钥"
              value={secret} onChange={(e) => setSecret(e.target.value)} />}
            <button type="button" disabled={busy || ((!connected || replaceKey) && !secret.trim())} className="aura-primary w-full"
              onClick={() => void work(async () => {
                if (!connected || replaceKey) {
                  await auraBridge.saveApiKey(videoKey, secret.trim());
                  setSecret(''); setConnected(true); setReplaceKey(false);
                }
                const image = await openImage(cover);
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 640;
                canvas.getContext('2d')?.drawImage(image, 0, 0, 640, 640);
                const prompt = profile.avatarFace
                  ? '固定机位和构图，保留原画风和人物神态。轻微呼吸，柔和眨眼，发丝轻动，嘴唇自然闭合。背景不变，最后回到首帧姿态，安静无声。'
                  : '保持原图画风、主体和背景。柔和光影流动，主体轻微起伏，固定机位，最后自然回到首帧。';
                await onSave({ ...profile, updatedAt: Date.now() });
                const task = await auraBridge.submitAvatar(videoKey, canvas.toDataURL('image/jpeg', .89), prompt);
                await auraBridge.putKv(jobKey, task.requestId);
                jobTime.current = Date.now();
                setJobId(task.requestId);
                setNotice('正在生成，完成后会保存');
              })}>确认并生成</button>
          </div>}
        </> : <>
          <label className="block text-callout">名字<input className="aura-field mt-1" value={profile.name}
            maxLength={24} onChange={(e) => patch({ name: e.target.value })} /></label>
          <label className="block text-callout">简介<input className="aura-field mt-1" value={profile.tagline}
            maxLength={70} onChange={(e) => patch({ tagline: e.target.value })} /></label>
          <label className="block text-callout">性格<textarea rows={6} className="aura-field mt-1"
            value={profile.prompt} onChange={(e) => patch({ prompt: e.target.value })} /></label>
          <details className="aura-group"><summary className="aura-row cursor-pointer text-subhead text-fg/65">高级</summary><div className="space-y-3 border-t border-hairline p-4">
            <div className="space-y-1.5 text-callout">
              <span className="text-caption text-fg/60">对话接口</span>
              <AuraSelectField
                title="选择角色对话接口"
                value={profile.defaultProviderId || ''}
                reduceMotion={reduceMotion}
                options={[
                  { value: '', label: '跟随设置' },
                  ...providers.map((p) => ({ value: p.id, label: p.name }))
                ]}
                onChange={(v) => patch({ defaultProviderId: v || undefined })}
              />
            </div>
            <label className="block space-y-1.5 text-callout">
              <span className="text-caption text-fg/60">对话模型</span>
              <input className="aura-field" value={profile.defaultModelId || ''}
                placeholder="留空则跟随接口默认模型"
                onChange={(e) => patch({ defaultModelId: e.target.value || undefined })} />
            </label>
          </div></details>
        </>}
        {notice && <p role="status" className="text-callout text-fg/65">{notice}</p>}
        <button type="button" className="aura-primary w-full" disabled={busy} onClick={save}>{busy ? '处理中' : '完成'}</button>
        {role && role.id !== 'role-aura' && onDelete && tab === 'persona' && <button type="button"
          className="aura-secondary w-full text-danger" disabled={busy} onClick={() => {
            if (!confirmDelete) setConfirmDelete(true);
            else void work(async () => { await onDelete(role.id); onClose(); });
          }}>{confirmDelete ? '删除角色及其对话' : '删除角色'}</button>}
      </div>}
  </SpringModalSheet>;
}
