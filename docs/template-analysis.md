# 官方 Lambda 模板分析（v8.1.3）

来源：`https://solutions-reference.s3.us-east-1.amazonaws.com/dynamic-image-transformation-for-amazon-cloudfront/latest/dynamic-image-transformation-for-amazon-cloudfront-lambda.template`
（2026-12-03 下载，描述为 v8.1.3），源码取自 GitHub `aws-solutions/dynamic-image-transformation-for-amazon-cloudfront` tag v8.1.3（commit `a9e664cc`）。
标“实测”的结论来自 AWS 东京区部署测试，其余来自读模板和源码。

## 1. 模板结构
- 71 个资源，17 个参数（改造后 20 个），唯一必填参数是 `SourceBucketsParameter`。
- 部署需要 `CAPABILITY_IAM`；IAM 角色都没有固定名称。
- Lambda：Node.js 24，内存 1024 MB（写死），超时 29 s，代码在 `solutions-${AWS::Region}` 桶。
- 图片处理 Lambda 的角色授予 `rekognition:DetectFaces`、`rekognition:DetectModerationLabels`（`Resource: *`），
  只在请求带 `smartCrop` / `contentModeration` 时调用；模板不部署 Rekognition 资源。
- 匿名使用统计默认开启（`Mappings.Solution.Config.AnonymousUsage = Yes`，不是参数）。

## 2. `UseExistingCloudFrontDistributionParameter=Yes` 时
- **不创建** API 的 CloudFront distribution（条件 `BackEndDeployAPIGDistribution`）。
- **仍创建**：API Gateway、Lambda、缓存策略、回源请求策略、viewer-request 函数（`cloudfront-js-2.0`，AutoPublish）。
- 自定义资源 `validateExistingDistribution` 只校验 distribution 存在；**不会修改它**，需要手工挂 origin、函数和策略。
- 官方输出里没有函数 ARN、策略 ID、API 域名，手工挂接时不方便 → 改造 C4 补了这些输出。

## 3. 账号级副作用
- `AWS::ApiGateway::Account` 会把该区域 API Gateway 的账号级 CloudWatch 日志角色改成栈里的角色，影响同区域其他 API；
  删栈后角色被删，其他 API 的执行日志可能失效。改造 C3 加了开关，实测跳过后栈正常、原设置未变。

## 4. 请求解析（源码）
| 项 | 结论 |
|---|---|
| 请求类型 | Base64 JSON（Default）、Thumbor 路径、自定义改写（环境变量，模板里关闭） |
| 查询参数 | 只认 `format`、`fit`、`width`、`height`、`rotate`、`flip`、`flop`、`grayscale`（+`signature`、`expires`）；边缘函数会删掉其他参数，`quality` 不能放查询串 |
| 路径与查询串合并 | 浅合并 `{...pathEdits, ...queryEdits}`：查询串有缩放参数时，路径里的 `no_upscale()`、`proportion()`、`fit-in` 整体失效（**实测确认**） |
| 放大 | Sharp 默认放大；只有 `filters:no_upscale()` 才不放大（**实测**：3000 宽请求把 1920 原图放大） |
| 比例缩放 | `filters:proportion(0.3)` = OSS `p_30`（**实测**） |
| 质量 | `filters:quality(N)` 按输出格式生效；PNG 设质量会转成调色板 PNG（Sharp `quality` 隐含 `palette: true`，**实测**体积变化） |
| 输出格式优先级 | 显式格式 > AutoWebP > 源格式；显式 `format(jpeg)` 不会被 AutoWebP 改掉 |
| GIF | 多帧 GIF 默认按动画读入；输出 GIF 保留动画；**输出 WebP 默认只剩首帧，需 `animated(true)`**；输出 AVIF 只有首帧（**实测**） |
| 响应头 | 默认 `Cache-Control: max-age=31536000,public`（原图有 `CacheControl` 时沿用）；Thumbor 请求不能自定义 `Content-Disposition`，只有 Base64 请求能带自定义头 |
| 源文件类型 | 只处理图片；视频不支持 |
| 大小限制 | `index.ts` 判断 base64 后长度 > 6 MiB 返回 413，即图片约 4.5 MB；原图读取不受此限制（**实测** 8.7 MB 原图可缩放）。模式 1 下即使不转换的大原图也返回 413（**实测**） |

## 5. 两种接入方式
| | 模式 1：所有图片请求都走图片 API | 模式 2：挂在现有 S3 行为上，按需切换（推荐） |
|---|---|---|
| 做法 | 新行为（或方案自带 distribution）回源 API Gateway | 现有行为不改回源，函数用 `cf.selectRequestOriginById()` 把需转换的请求切到图片 API |
| 原图请求 | 经 Lambda，受 6 MB 限制 | S3 直出，无限制，不产生 Lambda 费用 |
| 应用改动 | 无（函数翻译 `x-oss-process`） | 无 |
| 实测 | 通过 | 通过 |
