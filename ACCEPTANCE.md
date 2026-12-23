# Interline 1.5.0 验收记录

## 测试范围

- 单元与制品测试使用 [tests/core.test.mjs](tests/core.test.mjs)，执行 `npm.cmd test`。24 项通过，0 失败。覆盖协议、请求、缓存键、异常、取消、配置及打包。
- 实际浏览器使用 Windows 上的 Chrome 159.0.8154.113、独立临时用户目录和无头模式，执行 `npm.cmd run chrome`。通过 DevTools 加载交付目录、触发真实工具栏、操作扩展设置和网页。9 组场景通过。网页来自 [tests/chrome.mjs](tests/chrome.mjs) 内的本地 HTML，后台 fetch 返回模拟流，域名解析被禁用。
- 下表的「自动通过」指 Node 测试，「Chrome 通过」指上述真实浏览器中的本地样例。「审查」只代表阅读代码，未运行的路径明确标记。实现位置均相对 [src](src/)。
- **真实 OpenAI、Gemini 接口联调均未验证。YouTube 实站未验证。** 未使用私人页面、真实密钥或付费请求。未在用户日常配置、非无头 Chrome 或其他 Chrome 版本手动测试。

## 密钥本地保存

在独立的临时 Chrome 用户配置中运行 `npm.cmd run persistence`，见 [tests/persistence.mjs](tests/persistence.mjs)。通过设置页保存两家模拟密钥后调用 `chrome.runtime.reload()`，确认会话数据被清空且仍能查看两家密钥。关闭 Chrome 再用同一用户配置启动，确认当前服务和两家密钥恢复。使用模拟接口校验模型查询请求的鉴权头。替换 OpenAI 密钥、删除 Gemini 密钥并清空译文缓存，第二次重启后仅能查看新的 OpenAI 密钥。以上检查均通过。

[keys.js](src/keys.js) 使用 AES-GCM 和随机 IV，按服务保存密文。加密所用的不可导出 CryptoKey 保存在扩展自己的 IndexedDB 中。明文不会放入导出的配置文件。可操作完整用户配置的人仍能在设置中查看密钥。

## 设置界面专项

使用模拟密钥验证 OpenAI 和 Gemini 的「查看」与「隐藏」。默认不显示明文，展开时保留输入草稿，一次仅显示一项。按 Esc、切换分区、切换标签页或清除密钥后，页面移除明文。常规设置加载、扩展本地存储、同步和会话存储均未包含模拟密钥明文，工具栏弹窗通过查看接口请求密钥时未获得密钥。

在 Windows 桌面 Chrome 159 中执行 `npm.cmd run options`，使用 [tests/options.mjs](tests/options.mjs) 检查五个分区在 360、480、768、980、1280 和 1440 像素宽度下的布局和下拉框垂直对齐。检查通过。实测模型、推理强度与目标语言三项使用 Noto Sans SC，字号 15 px，行高 24 px。另检查了展开下拉框、点选模型、Esc 收起和暗色菜单。其他操作系统字体及旧版 Chrome 原生菜单未验证。

运行设置页测试后，可在本地 `test-results/` 目录查看翻译服务、推理强度菜单、深色模型菜单和阅读样式的截图。

## 自动补译专项

- [tests/core.test.mjs](tests/core.test.mjs) 验证 JSON 数组、跨行 JSON、代码围栏、行尾逗号、标点等价和空白处理。编号不匹配、标记损坏、数字被修改或文字为空的独立文本块不会直接写回。断流后只有未完成的编号进入补译，网络故障和补译共享额外两次的上限。
- [tests/speed.mjs](tests/speed.mjs) 在 97 段中指定 3 段分别漏掉 1、2、3 次。先派发全部原始批次，再用 5 个单段请求补回 2 段，该样例峰值并发为 8。最终 96 段完成，剩余 1 段显示原文和原因。恢复后再次翻译只请求该段。暂停不派发补译，取消后不会继续重试。
- [tests/chrome.mjs](tests/chrome.mjs) 在 OpenAI 模拟响应中连续移除代码标记，检查最后一次请求后由扩展重组原始代码和公式。对 OpenAI 划词、Gemini 当前字幕分别模拟一次漏译，验证第二次请求后正常显示。

## 推理与并发专项

- [reasoning.js](src/reasoning.js) 与 [api.js](src/api.js) 按模型生成推理参数。22 个内置模型的自动档、两家手动档、无参数模式、版本 1 迁移、非法档位拒绝和缓存区分均通过自动化测试。Chrome 验证切换模型、配置保存与重载，并检查模拟请求体。真实账户参数及耗时未验证。
- [page.js](src/page.js) 按可见性和距离安排并发批次，[worker.js](src/worker.js) 协调同一服务的退避。执行 `npm.cmd run speed`，使用 [tests/speed.mjs](tests/speed.mjs) 对 97 段本地样例关闭缓存，每次模拟等待 180 毫秒。从第 65 段启动，计时至该段和整页实际写入 DOM。正常响应时，每段只发送一次。1.4.2 及之前的样例发送 13 个请求，1.5.0 将可见内容独立分批后发送 15 个请求。首轮 8 批中的前三批覆盖全部 6 个可见段落，不夹带屏幕外的内容。
- [concurrency.js](src/concurrency.js) 根据每页请求的首段响应时间和限流反馈调节上限。单元测试覆盖延迟上升、限流、恢复、固定模式、等待中取消以及旧配置迁移。Chrome 模拟 1,201 个不同段落，实测从 8 批增长到 32 批，检查每段仅发送一次。另模拟 8 个并发请求同时收到 HTTP 429，降至 4 批并遵守 1 秒等待，随后恢复至 9 批。固定 2 批时保持上限并遵守等待。另在固定 32 批下验证内嵌滚动容器的裁剪，首轮可见批次只包含容器内两段可见文字和容器外一段可见文字，峰值实测 32 批。

| 单次 Chrome 模拟记录 | 峰值并发 | 第 65 段 | 整页 |
| --- | ---: | ---: | ---: |
| 1.1.0 | 1 | 1739 ms | 2491 ms |
| 1.2.0 | 4 | 208 ms | 765 ms |
| 1.2.2 | 4 | 201 ms | 761 ms |
| 1.3.0 | 4 | 206 ms | 764 ms |
| 1.4.2 | 4 | 206 ms | 757 ms |
| 1.5.0 | 8 | 206 ms | 399 ms |

以上为一次本地对照，测量调度效果，不含真实模型推理或网络波动。另测暂停、滚动后继续、取消所有在途批次和模拟 429 共享等待，均通过。

## 当前网页与选区

1.4.2 在 [tests/article.mjs](tests/article.mjs) 增加动态显示测试。Chrome 本地样例验证了首次没有正文、空主区域被替换、折叠区展开、隐藏属性移除、样式表直接改变可见性、追加第二个主内容区和嵌套滚动容器加载。对照模拟请求确认已译文字没有重复发送，隐藏内容显示前没有发送，暂停后新增内容在继续时处理，取消后不再发送。仅正文和全页均有覆盖。未验证用户实际遇到问题的网页。

运行 `npm.cmd run article`，使用 [tests/article.mjs](tests/article.mjs) 在 Chrome 中核对本地页面的模拟请求和译文。测试包含主内容区内的标题、导语、多个并列 article 和结尾段落，无 main 的并列文章，动态追加的章节与帖子，混合正文标记，display: contents 布局，以及无语义标签的长段落。启用参考上下文，核对导航、广告、推荐、侧栏和页脚文字没有混入请求。无法可靠识别的页面不发请求。未在用户遇到问题的实际网站上验证。

| 编号 | 实现位置 | 验证方法 | 状态 |
| --- | --- | --- | --- |
| A01 | worker.js、page.js | 打开两页，只在第一页通过工具栏启动，检查另一页无访问授权和译文 | Chrome 通过 |
| A02 | dom.js、page.js | 混合文本、链接、强调、按钮和表格按位置双语回填 | Chrome 通过 |
| A03 | dom.js、popup.js | 切到仅译文再切回双语，比较请求总数和原链接 | Chrome 通过 |
| A04 | dom.js、content.js | 恢复后核对标题、原文、事件及网站自行更新的标题 | Chrome 通过 |
| A05 | extra.js、channel.js | 同源切页后独立启用划词，检查请求仅有选中内容及编辑区无请求 | Chrome 通过，快速连续重选未单独验证 |
| A10 | page.js、content.js、dom.js、article.js | 追加重复评论、复用同一节点、滚动加载、折叠展开、延迟显示、锚点、同源换文与刷新 | Chrome 通过 |
| A12 | dom.js、page.js | 全页包括页标题，正文模式标题保持不变 | Chrome 通过 |
| A13 | dom.js | 检查导航、按钮、表格和原链接节点，点击及键盘触发原事件 | Chrome 通过 |
| A14 | article.js、dom.js、page.js | 多块正文完整覆盖，动态追加，排除导航、侧栏、广告、推荐和页脚，未识别时明确提示 | Chrome 本地样例通过 |
| A16 | worker.js、extra.js | 审查菜单注册、主框架和可编辑过滤、选区读取与整页操作分支 | 代码审查，系统右键菜单点击未验证 |
| D11 | protocol.js、dom.js | 公式分隔符、行内代码和混排占位符往返，测试删除和错序 | 自动通过，Chrome 通过，复杂公式排版未验证 |
| D12 | protocol.js | 命令、变量、空白、反引号处理，区分全大写按钮和环境变量 | 自动通过，Chrome 混排通过 |

## 引擎与翻译行为

| 编号 | 实现位置 | 验证方法 | 状态 |
| --- | --- | --- | --- |
| E01 | api.js、worker.js | OpenAI 请求头、接口、store 选项和逐字节拆分的 Responses SSE | 自动通过，Chrome 模拟通过，真实 API 未验证 |
| E02 | api.js、worker.js | Gemini 请求头、模型路径、分块、思考内容过滤、STOP 结束 | 自动通过，Chrome 模拟通过，真实 API 未验证 |
| E06 | settings.js、catalog.js、options.js、popup.js、worker.js | 22 个内置模型生成请求，模拟两家目录、分页、去重、错误、动态模型保存和重载。中途切换服务，故障重试仍使用原主机 | 自动通过，Chrome 通过，真实账户列表未验证 |
| E10 | options.js、settings.js | 在界面编辑、保存模板再启动，检查重新请求 | Chrome 通过，复制及重命名仅审查 |
| E11 | settings.js、options.js | 检查四套可编辑初值，导入后切到新闻模板，修改内容使缓存失效 | 自动通过，Chrome 通过 |
| E12 | page.js、api.js | 打开上下文后检查 reference，划词请求不含参考，检查程序提示词 | 自动通过，Chrome 通过，模型是否严格遵守未验证 |
| E15 | api.js、settings.js | 检查固定专名规则、Ian、Jiwoo、Hearts2Hearts 测试输入和回填 | 自动通过，真实专名保留率未验证 |
| E17 | api.js、protocol.js | 检查自动识别指令，Hi 和 READ MORE 不因长度或全大写跳过 | 自动通过，实际语言识别效果未验证 |
| E18 | settings.js、popup.js、worker.js | 更改目标语言后比较缓存键，检查目标、模型和服务共用的停旧逻辑 | 自动通过，Chrome 服务切换通过，目标语言在途切换未单测 |
| E19 | settings.js、api.js | 检查社交模板包含俚语、玩梗、语气和禁止解释要求 | 自动及审查通过，实际翻译质量未验证 |

## 工具栏与阅读

| 编号 | 实现位置 | 验证方法 | 状态 |
| --- | --- | --- | --- |
| G01 | popup.html、popup.js | 无密钥引导，配置后打开真实工具栏，检查没有正文请求 | Chrome 通过 |
| G04 | popup.js、page.js | 翻译中切走，重新打开读取总数及完成状态，停止工作线程验证中断提示 | Chrome 通过 |
| G05 | options.js、dom.js | 导入 serif、120% 和 600，读取译文节点字体、大小及字重 | Chrome 通过 |
| G06 | options.js、dom.js | 对比指定文字色、背景色与 DOM 内联样式 | Chrome 通过 |
| G07 | options.js、dom.js | 检查译文块上下间距 12 px 和 14 px | Chrome 通过 |
| G08 | options.js、dom.js | 检查边框、顶部分隔线及正文之外的导航 | Chrome 通过 |
| G09 | options.js、dom.js | 检查对应原文淡化到 0.55，恢复移除扩展节点 | Chrome 通过 |
| G11 | dom.js | 鼠标移入仅译文标题，检查只显示原文，移开后切回双语 | Chrome 通过 |
| G12 | ui.css、options.html | 切换系统配色模拟，读取深色背景，检查五个设置分区、明暗主题和 480 px 窄窗口 | Chrome 通过 |
| G15 | api.js、protocol.js、dom.js | 逐字节拆流、增量预览、断流保留完整行、恶意 HTML 按文字显示 | 自动通过，Chrome 安全渲染通过 |

## 性能、任务与缓存

| 编号 | 实现位置 | 验证方法 | 状态 |
| --- | --- | --- | --- |
| H01 | cache.js、worker.js | 再次翻译不发请求，将时间戳设为过期后重译，验证零天关闭 | 自动通过，Chrome 命中与过期通过 |
| H02 | options.js、cache.js | 清空后读取本地存储，仅剩配置 | Chrome 通过 |
| H03 | cache.js、worker.js | 改源文本、目标、服务、模型、模板及上下文，比较摘要；检查缓存不含假密钥 | 自动通过，Chrome 通过 |
| H04 | page.js | 多个相同段落和后来新增的重复段落均复用原请求 | Chrome 通过 |
| H05 | page.js、protocol.js | 首批单段、后续多段，倒序、重复、额外和缺失 ID | 自动通过，Chrome 通过 |
| H13 | api.js | 网络错误、429、503、Retry-After、最多两次重试，400、401、403、额度耗尽不重试 | 自动通过，真实限流未验证 |
| H14 | page.js、channel.js、worker.js | 暂停后追加文字不请求，继续回填，取消在途请求，退避期间中止，关闭后台再恢复 | 自动通过，Chrome 通过 |

## 字幕与配置

| 编号 | 实现位置 | 验证方法 | 状态 |
| --- | --- | --- | --- |
| C01 | extra.js、content.js | 在本地拦截的视频页提供人工字幕样例，检查原字幕与译文，再移除字幕读取无字幕提示 | Chrome 样例通过，YouTube 实站未验证 |
| C02 | extra.js | 同一 CC 入口改为模拟自动字幕，触发 seeking 并换句，检查旧字幕消失 | Chrome 样例通过，实际自动滚动、原生轨及长时间暂停未验证 |
| C08 | extra.js、options.js | 改字幕色，进入和退出播放器全屏，切换视频 ID 后不再自动翻译 | Chrome 样例通过，YouTube 实站未验证 |
| J01 | manifest.json、build.mjs | Chrome 实际加载，核对权限清单、ZIP 逐文件等值、无测试密钥及常见密钥模式 | 自动通过，Chrome 通过 |
| J07 | settings.js、options.js、worker.js | 下载导出文件，测试合法导入、未知字段、密钥字段、非法地址、越界和错误类型；失败保留旧值 | 自动通过，Chrome 通过 |

## 可复查的证据

浏览器测试运行时在本地 `test-results/` 目录下生成工具栏、设置和深色设置截图。测试使用独立临时会话，关闭时释放。安装包只包含清单、扩展脚本、样式、页面与图标。
