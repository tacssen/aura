# AGENTS.md — Aura 安卓应用项目交接与改造契约

> 本文件为后续接手修改 `Aura` 的 AI 提供完整的项目架构、本机现成编译环境、签名保持契约，以及用户真机实测反馈的全部问题根因定位与改造指南。**接手后请先通读本文件，无需重新摸索环境。**

## 零、 最核心的产品反思（接手 AI 必读第一条！）

用户实测 `v1.0.0` 后的核心不满：**“到现在为止还是仅仅是大语言对话模型，特别简单，根本没有我想要的效果，UI 也不行。”**
接手 AI 切忌只修表面小 Bug，必须直面以下三个本质差距进行重塑：
1. **虚拟形象缺乏生命感与主角感**：目前首页只是一个简陋的小黑圆圈几何线条，完全没有 Muse 那种鲜活虚拟形象的陪伴感；必须支持**大图/高质感动态立绘或 AI 驱动微动头像（眨眼、呼吸、视线/光影反馈、说话口型/声波联动）**，让用户上传自己喜欢的角色图后能通过 AI 视觉分析真正活起来。
2. **Agent 技能与记忆“隐形且未跑通”，退化成了纯文字复读机**：
   - 用户使用中转模型（如截图中的 `[国模2] deepseek-v4.1-flash [不补]`）发图时，因同时传了 `tools` 数组导致中转网关挂起卡死，连基础识图都没跑出来；且 `长期记忆本` 因触发门槛与后台静默吞错导致显示为 `0`（毫无记忆感知）。
   - 真正的 Skill / 智能体不能只是塞几段不可见的 System Prompt，而应提供**无需复杂配置即可直观触发的富交互卡片（Generative UI Cards：如待办日程卡、邮件预览卡、联网搜索图文源卡、文件生成导出卡、安卓本地闹钟/提醒系统调用）**，且对不支持原生 `tool_calls` 的中转模型必须支持 **Prompt 级 XML/JSON 工具解析兜底**，确保任何中转 API 模型都能 100% 稳定用上所有技能与识图！
3. **UI 工程师表单味太重**：必须彻底清除所有程序员自嗨的技术说明小字（如“块式延迟压缩”“免破缓存”“Token 上限”）、生硬的原生复选框、重复的菜单入口与乱码模型后缀，重做一套真正像一线旗舰 App（Muse / ChatGPT / Apple 级审美）的纯净交互界面。

---

## 一、 本地编译工具链与无缝覆盖签名契约（严禁更改包名与签名！）

已安装的正式包名为 `app.aura.companion`（`versionCode` 需持续递增）。后续打包**必须继续使用同一把签名密钥并递增 `versionCode`**，确保直接点击覆盖更新不丢数据：

- **项目根目录**：仓库根目录（`aura-app`）
- **工具链要求**：JDK 21、Android SDK 35（含 `platforms;android-35`、`build-tools;35.0.0`）、`adb`
- **Gradle 缓存目录**：如本机默认 Gradle 缓存异常，可设置独立 `GRADLE_USER_HOME`
- **发布签名配置（本地保密，不入库）**：
  - 将发布密钥放置于本地 `keystore/aura-release.jks`（已在 `.gitignore` 中忽略）
  - 参考 `keystore/signing.properties.example` 创建本地 `keystore/signing.properties`（或通过环境变量 `AURA_STORE_FILE` / `AURA_STORE_PASSWORD` / `AURA_KEY_ALIAS` / `AURA_KEY_PASSWORD` 注入）

### 标准一键构建与打包命令（PowerShell）
```powershell
pnpm build
pnpm exec cap sync android

# 按本机实际安装路径设置工具链环境变量（已配置系统环境变量时可省略）
# $env:JAVA_HOME = "<JDK_21_HOME>"
# $env:GRADLE_USER_HOME = "<CUSTOM_GRADLE_HOME>"
# $env:ANDROID_HOME = "<ANDROID_SDK_HOME>"
# $env:ANDROID_SDK_ROOT = $env:ANDROID_HOME

Set-Location "android"
.\gradlew.bat assembleRelease -PauraVersionCode=4 -PauraVersionName="1.1.0" --no-daemon
Copy-Item "app\build\outputs\apk\release\app-release.apk" "..\releases\Aura-v1.1.0.apk" -Force
```

---

## 二、 现有代码核心结构速查

### 前端（React 18 + TypeScript + Tailwind + Framer Motion）
- `src/App.tsx`：主界面状态、顶部栏、消息流、输入胶囊、Agent 多步工具循环总控。
- `src/components/AuraAvatar.tsx`：首页中央流体谐波光球（Canvas）与顶栏收起小圆环。
- `src/components/MessageItem.tsx`：聊天气泡、思考折叠栏、技能卡片、邮件/日历确认卡、底部操作栏。
- `src/components/DrawerSidebar.tsx`：左侧抽屉（角色切换 + 会话搜索与列表 + 底部按钮）。
- `src/components/SpringModalSheet.tsx`：弹窗/底部面板通用组件。
- `src/components/ProviderModal.tsx`：多 API 渠道配置与连通性测试。
- `src/components/AppearanceModal.tsx`：外观、语音与 `.aura.zip` 备份恢复面板。
- `src/components/MemoryDrawerModal.tsx`：可视化长期记忆本。
- `src/components/SkillsAndConnectorsModal.tsx`：Gmail 邮箱直连、`SKILL.md` 技能包与 MCP 连接器。
- `src/utils/musePersona.ts`：Muse 风格详细默认人格提示词与内置技能定义。
- `src/utils/agentAndMemoryEngine.ts`：上下文组装、块式延迟摘要、长期记忆提炼与工具执行。
- `src/utils/fileParser.ts`：图片 EXIF 剥离压缩、GIF/短视频头像提取封面、PDF/Word/Excel 本地解析。
- `src/bridge/auraNative.ts`：Capacitor 原生插件桥接封装（含 Web 回退）。

### Android 原生层（`android/app/src/main/java/app/aura/companion/`）
- `MainActivity.java`：Edge-to-Edge 透明系统栏与单一 `WindowInsets`（状态栏/手势条/软键盘高度）注入。
- `AuraNativePlugin.java`：原生可取消 SSE 流式 POST（支持多模态图片 Base64 与 Tool Calls 解析）、所有原生桥接方法入口。
- `AuraDatabase.java`：SQLite v2 持久化（`roles`, `sessions`, `messages`, `memories`, `memory_batches`, `session_summaries`, `daily_budget_ledger`）。
- `AuraKeyVault.java`：Android Keystore `AES/GCM/NoPadding` 密钥与密码硬件加密。
- `AuraMediaAndBackup.java`：`files/media/` 私有媒体存储与 `.aura.zip` 归档导出/暂存原子恢复。
- `AuraToolsHelper.java`：JavaMail 原生 IMAP/SMTP 收发邮件、Bing 网页搜索、网页正文抓取、系统日历唤起、MCP JSON-RPC 转发。
- `AuraVoiceHelper.java`：原生 `MediaRecorder` 录音、系统中文 `TextToSpeech` 与云端语音接口。

---

## 三、 用户真机实测待修问题清单（含精准根因与修改指令）

接手 AI 请严格优先解决以下 6 项用户明确提出的不舒服点与真机 Bug：

### 1. 【最高优先级 Bug】偶发界面卡死，必须划掉后台重进才能点动
* **根因定位**：
  1. **全屏透明遮罩未销毁吞掉点击事件**：`src/App.tsx` 中 `moreMenuOpen`（第 766 行）与 `plusMenuOpen`（第 930 行）把 `<div className="fixed inset-0 z-30" />` 放在了 `<AnimatePresence>` 内部且未绑定唯一 `key`；当调用系统原生相册选择器（`<input type="file">`）挂起 WebView Activity 再返回，或快速切换弹窗时，`framer-motion` 的退场动画偶发卡住（或 `LayoutGroup` 全局 `layout` 投影锁死），导致全屏透明层残留在屏幕上拦截一切触摸。
  2. **上游模型不兼容 `tools` + `image_url` 同传导致网络挂起 95 秒**：`AuraNativePlugin.java`（第 622 行 `readTimeout = 95000`）与 `App.tsx`（第 528 行）在用户发送图片给第三方中转模型（如用户实测的 `[国模2] deepseek-v4.1-flash [不补]`）时，默认同时注入了 `tools` 函数调用数组；许多中转网关在“识图 + Function Calling”同时存在时会挂起不返回首字节。
  3. **数据库粗粒度同步锁**：`AuraDatabase.java` 所有读写方法均声明了对象级 `public synchronized`，当流式 600ms 落盘与后台记忆查询并发时易产生主桥接等待。
* **修复方案**：
  - 移除 `AnimatePresence` 内部无 `key` 的 `fixed inset-0` 兄弟节点（改用外层条件渲染或 `pointer-events` 严格随 `open` 布尔值立即切换），并在 `document.visibilitychange` 切回前台时强制重置所有临时浮层遮罩状态。
  - 当本轮消息包含图片附件（`hasImages`）或模型不支持标准 Tool Calling 时，默认不附带 `tools` 数组（或仅在用户开启联网/邮件意图时按需附带），并将首包等待超时缩短（如 25s 无任何字节返回即提示超时可取消）。
  - 去掉 `AuraDatabase` 读操作上的冗余 `synchronized`（已开启 `enableWriteAheadLogging()` WAL 模式，读写天然支持并发）。

### 2. 【导航重复 Bug 1】点击顶部中间的 `Aura` 头像/名字，和点左上角 `≡` 弹出的东西一模一样
* **根因定位**：`src/App.tsx` 第 734 行误将顶部中央按钮 `onClick` 写成了 `() => setDrawerOpen(true)`。
* **修复方案**：
  - 左上角 `≡` 专门负责打开左侧历史会话抽屉。
  - 顶部中央只干净展示 **`Aura`**（及对话中的小头像），点击它要么**弹出极简角色切换/人设卡片**，要么展开查看大虚拟形象，**绝不能再打开同一个左侧历史抽屉**。

### 3. 【导航重复 Bug 2】输入框左边的 `＋`、右上角的 `⋯`、左抽屉底部按钮菜单互相重复且窄屏截断
* **根因定位**：
  - `App.tsx` 第 966 行在左下角 `＋` 菜单里塞了 `管理 Skill 与邮箱连接`；
  - 右上角 `⋯` 塞了 4 个设置项；
  - `DrawerSidebar.tsx` 第 302 行底部三宫格又塞了相同的 3 个设置项，导致手机竖屏下文字被挤成 `技能与...`、`语音与...`。
* **修复方案（彻底去重归位）**：
  - **左下角 `＋`**：纯粹只放发送内容入口——`相册图片`、`拍照`、`本地文件`（横排清爽大图标或 3 项干净菜单，删掉任何设置入口）。
  - **左侧抽屉底部**：只留 `＋ 新对话` 和唯一一个干净的 **`⚙ 设置`** 按钮（所有 API、技能连接、外观备份统一收进结构清晰的设置中心，干掉底部挤成一团的三宫格截断按钮）。
  - **右上角**：只放轻量高频的 **`记忆本`** 图标或 **`新建对话`** 图标，彻底消灭到处重复的菜单。

### 4. 【视觉净化 1】主界面顶部 `Aura · 模型名字` 以及气泡底部的长串中转模型名太丑
* **根因定位**：
  - `src/App.tsx` 第 749 行写成了 `${activeRole.name} · ${activeModelId}`；
  - `src/components/MessageItem.tsx` 第 450 行在每条消息底部渲染了 `{message.modelUsed}`（把类似 `[国模2] deepseek-v4.1-flash [不补]` 的丑陋中转渠道名直接糊在界面上）。
* **修复方案**：
  - 顶部标题栏无论在首页还是对话中，**永远只干净显示角色名 `Aura`**（去掉后面的 `· 模型名`）。
  - 移除聊天气泡底部常驻露出的原始模型 ID 字符串。

### 5. 【视觉净化 2】界面里充斥着大量工程师术语和冗长解释说明，UI 不够纯粹高级
* **根因定位**：
  - 输入框选图后上方出现 `已添加 1 个附件`、`下次选图：标准压缩模式` 等啰嗦灰字（`App.tsx` 第 880 行）；
  - 设置弹窗（`AppearanceModal.tsx`、`MemoryDrawerModal.tsx`）大量出现诸如 `长对话块式延迟压缩（省 80%+ Token）——每满 26 条才压缩一次旧块以锁死缓存前缀，旧大文档本地零耗费自动脱水`、`真实时间感知（后置免破缓存）`、`每日后台 Token 硬上限` 等程序员内部实现话术。
* **修复方案**：
  - **全面参考官方 ChatGPT / Apple 原生设置极简美学重写 UI 与文案**：删掉所有技术原理解释小作文！开关名字只用两四个字的自然中文（如 `自动记忆`、`长对话自动精简`、`时间感知`、`触感反馈`），把复杂的调用次数/Token 阈值隐藏为合理的内部默认值（或折叠进最底部的「高级」二级页）。
  - 选图预览区只保留干净的圆角缩略图 + 右上角 `×`，去掉多余文字横条。
  - 重新打磨间距、圆角层次、字体字重与留白，让视觉真正达到一线商业级极简克制水准。

### 6. 【核心体验诉求】初始 APK 自带开箱即用的语音识别与语音朗读模型，无需用户额外配语音 API
* **根因定位**：目前 `AuraVoiceHelper.java` 的麦克风听写强依赖用户在设置里额外配置云端 `/v1/audio/transcriptions` 接口与密钥，小白开箱点麦克风无法直接用。
* **推荐实现路径（供接手 AI 实施）**：
  1. **离线内置中文语音识别（STT）**：在 Android 原生层集成开源轻量化端侧语音识别引擎 **`sherpa-onnx`**（如 `sherpa-onnx-streaming-zipformer-zh-14M` 或 `SenseVoiceSmall` int8 量化模型，体积约 20~40MB 直接打入 APK `assets/`），结合 Android 原生 `SpeechRecognizer` 双兜底，实现 **装好 APK 0 配置、甚至离线断网都能直接点麦克风说中文转文字进草稿框**！
  2. **免配置高质量中文朗读（TTS）**：原生层内置免 API Key 的神经网络中文自然语音通道（如 Edge Neural TTS `zh-CN-XiaoxiaoNeural` / `YunxiNeural` WebSocket 合成 + 系统原生中文 TTS 离线回退），让用户装上 APK 第一秒就能直接语音聊天和听回复，无需折腾任何额外语音模型配置。

### 7. 【虚拟形象适配与动态化】自定义头像取景裁剪适配 + AI 分析让静态头像自己动起来
* **根因定位**：目前 `src/utils/fileParser.ts` 中的 `resizeImageStrippingExif` 对上传图片采用死板的正中心正方形硬裁剪（容易裁偏人物脸部），且静态图片上传后内部完全静止不动。
* **修复与实现方案**：
  1. **交互式圆形取景框适配**：上传任意比例照片时，弹出可手指拖动平移、双指/滑块缩放的圆形取景预览器，让用户精准框选脸部与构图。
  2. **AI 视觉分析驱动静态头像灵动化（双模结合）**：
     - **本机实时 2.5D 呼吸与声波微动（零额外耗费、所有静态图即刻生效）**：上传头像时调用视觉模型（或端侧 MediaPipe Face/Subject Mesh）分析图像主体焦点、五官区域与主题光晕色值，在 Canvas / WebGL 层对静态头像施加细腻的自然呼吸起伏、眼神微光/柔光扫过、手机陀螺仪微视差（Parallax）以及朗读时的声音共振形变。
     - **一键生成专属循环动态形象（图生视频持久化）**：在头像编辑页提供「✨ AI 让头像动起来」按钮，先由视觉模型分析角色画风自动编写微动指令（如固定机位自然眨眼、发丝轻拂、浅笑呼吸），调用图生视频模型（如硅基流动 `Wan-AI` 等）一次性生成 4 秒无缝循环静音 `.mp4` 永久存入本机 `files/media/avatars/`，后续日常待机播放完全零 Token 消耗。

