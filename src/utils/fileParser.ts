import { Capacitor } from '@capacitor/core';
import type { AvatarMediaType, ChatAttachment } from '../types';
import { auraBridge } from '../bridge/auraNative';

function makeAttId(): string {
  return `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 将相对路径转换为可在 WebView / 浏览器中直接渲染的本地流式 URL（零内存拷贝）
 */
export function resolveRenderableMediaUrl(
  pathOrUrl: string | undefined,
  filesDirPath: string
): string {
  if (!pathOrUrl) return '';
  if (
    pathOrUrl.startsWith('data:') ||
    pathOrUrl.startsWith('blob:') ||
    pathOrUrl.startsWith('http://') ||
    pathOrUrl.startsWith('https://')
  ) {
    return pathOrUrl;
  }
  if (Capacitor.isNativePlatform() && filesDirPath && pathOrUrl.startsWith('media/')) {
    const cleanRoot = filesDirPath.replace(/\/+$/, '');
    return Capacitor.convertFileSrc(`${cleanRoot}/${pathOrUrl}`);
  }
  return pathOrUrl;
}

/**
 * 处理聊天发送的图片：修正 EXIF 方向、剥离 GPS 定位元数据、按模式（常规压缩 vs 清晰文档）缩放并存入私有目录
 */
export async function processImageAttachment(
  file: File,
  highClarityDocMode: boolean,
  filesDirPath: string
): Promise<ChatAttachment> {
  const maxEdge = highClarityDocMode ? 2048 : 1280;
  const quality = highClarityDocMode ? 0.92 : 0.82;

  const dataUrl = await resizeImageStrippingExif(file, maxEdge, quality, false);
  const fileName = `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.jpg`;

  let mediaRelPath = dataUrl;
  let previewUrl = dataUrl;
  let savedSize = file.size;

  if (auraBridge.isNative) {
    const saved = await auraBridge.saveMedia('attachments', fileName, dataUrl);
    mediaRelPath = saved.relPath;
    savedSize = saved.sizeBytes;
    previewUrl = resolveRenderableMediaUrl(saved.relPath, filesDirPath);
  }

  return {
    id: makeAttId(),
    kind: 'image',
    name: file.name || fileName,
    mimeType: 'image/jpeg',
    sizeBytes: savedSize,
    mediaRelPath,
    previewUrl,
    metaLabel: highClarityDocMode ? '清晰识图' : '标准压缩'
  };
}

/**
 * 解析本地上传的任意文档文件（PDF / Word .docx / Excel .xlsx .csv / TXT / Markdown / 代码）
 * 重型解析库按需动态懒加载，避免拖慢 App 冷启动。
 */
export async function processDocumentAttachment(file: File): Promise<ChatAttachment> {
  if (file.size > 25 * 1024 * 1024) {
    throw new Error(`文件「${file.name}」超过 25MB 上限，请精简后再上传`);
  }

  const lower = file.name.toLowerCase();
  let extractedText = '';
  let metaLabel = '文本文档';

  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const buf = new Uint8Array(await file.arrayBuffer());
    const pdf = await getDocumentProxy(buf);
    const pageCount = pdf.numPages;
    const { text } = await extractText(pdf, { mergePages: true });
    extractedText = (Array.isArray(text) ? text.join('\n\n') : String(text || '')).trim();
    metaLabel = `PDF · ${pageCount} 页`;
    if (!extractedText) {
      extractedText = '[提示：该 PDF 为纯扫描图片版，未提取到可复制文字层；建议截图后以图片方式发送识图]';
    }
  } else if (
    lower.endsWith('.docx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const { default: mammoth } = await import('mammoth');
    const arrayBuffer = await file.arrayBuffer();
    const res = await mammoth.extractRawText({ arrayBuffer });
    extractedText = (res.value || '').trim();
    metaLabel = 'Word 文档';
  } else if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv')) {
    const XLSX = await import('xlsx');
    const arrayBuffer = await file.arrayBuffer();
    const wb = XLSX.read(arrayBuffer, { type: 'array' });
    const sheetTexts: string[] = [];
    for (const sheetName of wb.SheetNames.slice(0, 6)) {
      const sheet = wb.Sheets[sheetName];
      const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
      if (csv.trim()) {
        sheetTexts.push(`### 工作表: ${sheetName}\n${csv.trim()}`);
      }
    }
    extractedText = sheetTexts.join('\n\n');
    metaLabel = `表格 · ${wb.SheetNames.length} 个工作表`;
  } else {
    // 代码、Markdown、JSON、TXT、日志等纯文本格式
    extractedText = (await file.text()).trim();
    const ext = lower.includes('.') ? lower.split('.').pop()?.toUpperCase() : 'TXT';
    metaLabel = `${ext} 文件`;
  }

  // 控制单文件最大提取字符数，避免几百页巨著一次性撑爆单轮上下文
  const MAX_DOC_CHARS = 42000;
  if (extractedText.length > MAX_DOC_CHARS) {
    extractedText =
      extractedText.slice(0, MAX_DOC_CHARS) +
      `\n\n…[文档总长 ${extractedText.length} 字，已截取前 ${MAX_DOC_CHARS} 字核心内容]`;
  }

  return {
    id: makeAttId(),
    kind: 'document',
    name: file.name,
    mimeType: file.type || 'text/plain',
    sizeBytes: file.size,
    extractedText,
    metaLabel
  };
}

export interface AvatarImportResult {
  avatarType: AvatarMediaType;
  mediaPath: string;
  coverPath: string;
  exceededDynamicLimit?: boolean;
  limitMessage?: string;
}

/**
 * 导入自定义圆形虚拟形象（支持 JPG/PNG/WebP 静态图、GIF 动图、MP4/WebM 静音短视频）：
 * - 自动生成 360x360 居中静态封面 cover.jpg（供顶栏、后台与省电态零开销显示）
 * - 对超长(>5.5s)/超大(>12MB)视频或超大(>8MB) GIF 提供提取静态封面降级导入选项
 */
export async function processAvatarImport(
  file: File,
  forceStaticCoverOnly = false
): Promise<AvatarImportResult> {
  const lower = file.name.toLowerCase();
  const isVideo = file.type.startsWith('video/') || lower.endsWith('.mp4') || lower.endsWith('.webm');
  const isGif = file.type === 'image/gif' || lower.endsWith('.gif');
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  if (isVideo) {
    const meta = await extractVideoCoverAndMeta(file);
    const overLimit = file.size > 12 * 1024 * 1024 || meta.durationSec > 5.5 || meta.height > 1080;

    let savedCoverPath = meta.coverDataUrl;
    if (auraBridge.isNative) {
      const cSaved = await auraBridge.saveMedia('covers', `cov_${stamp}.jpg`, meta.coverDataUrl);
      savedCoverPath = cSaved.relPath;
    }

    if (overLimit && !forceStaticCoverOnly) {
      return {
        avatarType: 'image',
        mediaPath: savedCoverPath,
        coverPath: savedCoverPath,
        exceededDynamicLimit: true,
        limitMessage: `所选视频时长 ${meta.durationSec.toFixed(1)} 秒 / 体积 ${(file.size / 1024 / 1024).toFixed(1)}MB，超出 5 秒 / 12MB 流畅省电基线。已为你提取高清首帧作为静态形象，你也可以重新选择一段 5 秒内的短视频。`
      };
    }

    if (forceStaticCoverOnly) {
      return {
        avatarType: 'image',
        mediaPath: savedCoverPath,
        coverPath: savedCoverPath
      };
    }

    const videoB64 = await fileToDataUrl(file);
    const ext = lower.endsWith('.webm') ? 'webm' : 'mp4';
    let savedVideoPath = videoB64;
    if (auraBridge.isNative) {
      const vSaved = await auraBridge.saveMedia('avatars', `av_${stamp}.${ext}`, videoB64);
      savedVideoPath = vSaved.relPath;
    }
    return {
      avatarType: 'video',
      mediaPath: savedVideoPath,
      coverPath: savedCoverPath
    };
  }

  if (isGif) {
    const coverDataUrl = await resizeImageStrippingExif(file, 360, 0.88, true);
    let savedCoverPath = coverDataUrl;
    if (auraBridge.isNative) {
      const cSaved = await auraBridge.saveMedia('covers', `cov_${stamp}.jpg`, coverDataUrl);
      savedCoverPath = cSaved.relPath;
    }

    if (file.size > 8 * 1024 * 1024 || forceStaticCoverOnly) {
      return {
        avatarType: 'image',
        mediaPath: savedCoverPath,
        coverPath: savedCoverPath,
        exceededDynamicLimit: !forceStaticCoverOnly,
        limitMessage: 'GIF 动图超过 8MB 解码安全上限，已自动切换为高清静态首帧以防发热掉帧。'
      };
    }

    const gifB64 = await fileToDataUrl(file);
    let savedGifPath = gifB64;
    if (auraBridge.isNative) {
      const gSaved = await auraBridge.saveMedia('avatars', `av_${stamp}.gif`, gifB64);
      savedGifPath = gSaved.relPath;
    }
    return {
      avatarType: 'gif',
      mediaPath: savedGifPath,
      coverPath: savedCoverPath
    };
  }

  // 普通静态图片：居中正方裁剪 420x420
  const croppedDataUrl = await resizeImageStrippingExif(file, 420, 0.88, true);
  let savedImgPath = croppedDataUrl;
  if (auraBridge.isNative) {
    const iSaved = await auraBridge.saveMedia('avatars', `av_${stamp}.jpg`, croppedDataUrl);
    savedImgPath = iSaved.relPath;
  }
  return {
    avatarType: 'image',
    mediaPath: savedImgPath,
    coverPath: savedImgPath
  };
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取本地媒体文件失败'));
    reader.readAsDataURL(file);
  });
}

async function resizeImageStrippingExif(
  file: File,
  maxSize: number,
  quality: number,
  squareCrop: boolean
): Promise<string> {
  // createImageBitmap 默认遵循 imageOrientation: 'from-image' 自动修正手机拍照旋转，重绘 Canvas 后彻底清除 EXIF/GPS
  if ('createImageBitmap' in window) {
    try {
      const bmp = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 不可用');

      if (squareCrop) {
        canvas.width = maxSize;
        canvas.height = maxSize;
        const side = Math.min(bmp.width, bmp.height);
        const sx = (bmp.width - side) / 2;
        const sy = (bmp.height - side) / 2;
        ctx.drawImage(bmp, sx, sy, side, side, 0, 0, maxSize, maxSize);
      } else {
        let w = bmp.width;
        let h = bmp.height;
        if (Math.max(w, h) > maxSize) {
          if (w >= h) {
            h = Math.round((h * maxSize) / w);
            w = maxSize;
          } else {
            w = Math.round((w * maxSize) / h);
            h = maxSize;
          }
        }
        canvas.width = w;
        canvas.height = h;
        ctx.drawImage(bmp, 0, 0, w, h);
      }
      bmp.close();
      return canvas.toDataURL('image/jpeg', quality);
    } catch {
      // 回退至 Image 标签解码
    }
  }

  return new Promise((resolve, reject) => {
    const objUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('无法创建画布'));
        return;
      }
      if (squareCrop) {
        canvas.width = maxSize;
        canvas.height = maxSize;
        const side = Math.min(img.width, img.height);
        ctx.drawImage(
          img,
          (img.width - side) / 2,
          (img.height - side) / 2,
          side,
          side,
          0,
          0,
          maxSize,
          maxSize
        );
      } else {
        let w = img.width;
        let h = img.height;
        if (Math.max(w, h) > maxSize) {
          if (w >= h) {
            h = Math.round((h * maxSize) / w);
            w = maxSize;
          } else {
            w = Math.round((w * maxSize) / h);
            h = maxSize;
          }
        }
        canvas.width = w;
        canvas.height = h;
        ctx.drawImage(img, 0, 0, w, h);
      }
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      reject(new Error('图片格式暂不支持解码，请更换常规 JPG/PNG 图片'));
    };
    img.src = objUrl;
  });
}

function extractVideoCoverAndMeta(
  file: File
): Promise<{ coverDataUrl: string; durationSec: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    const cleanup = () => {
      URL.revokeObjectURL(url);
      video.removeAttribute('src');
      video.load();
    };

    video.onloadeddata = () => {
      video.currentTime = Math.min(0.1, (video.duration || 0) * 0.1);
    };

    video.onseeked = () => {
      try {
        const vw = video.videoWidth || 360;
        const vh = video.videoHeight || 360;
        const side = Math.min(vw, vh);
        const canvas = document.createElement('canvas');
        canvas.width = 360;
        canvas.height = 360;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('画布初始化失败');
        ctx.drawImage(
          video,
          (vw - side) / 2,
          (vh - side) / 2,
          side,
          side,
          0,
          0,
          360,
          360
        );
        const coverDataUrl = canvas.toDataURL('image/jpeg', 0.86);
        const durationSec = Number.isFinite(video.duration) ? video.duration : 0;
        cleanup();
        resolve({ coverDataUrl, durationSec, width: vw, height: vh });
      } catch (e) {
        cleanup();
        reject(new Error(`截取视频静态封面失败: ${(e as Error).message}`));
      }
    };

    video.onerror = () => {
      cleanup();
      reject(new Error('当前设备不支持解码此视频编码，建议使用 H.264 MP4 视频或静态图片'));
    };

    video.src = url;
  });
}
