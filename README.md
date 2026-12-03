# cloudfront-image

在 [Dynamic Image Transformation for Amazon CloudFront](https://github.com/aws-solutions/dynamic-image-transformation-for-amazon-cloudfront)（官方 v8.1.3，Lambda 架构）的基础上，增加阿里云 OSS `x-oss-process=image/...` 写法兼容：
现有的 OSS 图片 URL 不用改，就能在 CloudFront 上一次请求完成缩放、设置质量和转换格式。

A CloudFront Function + CloudFormation template that lets existing Aliyun OSS image-processing URLs (`?x-oss-process=image/resize,w_400/quality,q_90/format,webp`) work unchanged on AWS, on top of the official Dynamic Image Transformation (DIT) v8.1.3 Lambda solution.

## 做了什么
- **viewer-request 函数**（`function/oss-compat-request-modifier.js`，`cloudfront-js-2.0`，约 7.3 KB）：官方函数的超集，保留 `Accept` 规范化和查询参数白名单，另外把 `x-oss-process` 翻译成官方的 Thumbor 路径。
- **按需切换回源**：函数挂在现有的 S3 缓存行为上，只把需要处理的请求用 `cf.selectRequestOriginById()` 切到图片 API；不带参数的原图仍由 S3 直接返回，不经过 Lambda，也不受 Lambda 6 MB 响应限制。
- **模板改造**（`tools/build_template.py` 从官方模板生成 `template/dit-lambda-oss-compat.template`）：Lambda 代码、IAM 策略和其他默认值都不变，只增加：
  - `ImageOriginIdParameter`：切换目标 origin 的 ID；
  - `ImageHandlerMemorySizeParameter`：Lambda 内存（官方写死 1024）；
  - `ManageApiGatewayAccountParameter`：可跳过会覆盖区域内 API Gateway 账号级日志角色的 `AWS::ApiGateway::Account`；
  - 挂接现有 distribution 需要的输出（函数 ARN、缓存策略、回源请求策略、API 域名）。

详见 `docs/CHANGES.md`（改动和 OSS → Thumbor 翻译规则）、`docs/DEPLOY.md`（部署和挂接步骤）、`docs/template-analysis.md`（官方模板与源码分析）。

## 目录
| 路径 | 内容 |
|---|---|
| `function/` | viewer-request 函数和本地测试 `test/run-tests.mjs`（Node，模拟 CloudFront 运行时） |
| `template/dit-lambda-oss-compat.template` | 生成好的模板（不要手改，改函数或脚本后重新生成） |
| `tools/build_template.py` | 从官方模板生成改造模板，带引用完整性检查 |
| `tools/build_mode2_template.py` | 生成 `examples/` 里的演示模板：模拟“现有 S3 CDN + 按需切换” |
| `examples/mode2-existing-s3-behavior.template` | 演示用 distribution（S3 OAC 回源 + 图片 API origin） |
| `official/v8.1.3/` | 官方模板原件和相关源码（Apache-2.0，见其中 `LICENSE`、`NOTICE`），只读 |

## 快速开始
```bash
node function/test/run-tests.mjs                     # 59 项
python3 -I tools/build_template.py \
  official/v8.1.3/dynamic-image-transformation-for-amazon-cloudfront-lambda.template \
  function/oss-compat-request-modifier.js template/dit-lambda-oss-compat.template
```
部署见 `docs/DEPLOY.md`。

## 支持的 OSS 参数
`resize`（`w_`/`h_`、`m_lfit`/`m_fill`/`m_pad`/`m_fixed`、`p_`、`limit_`，默认不放大）、`quality`（`q_`/`Q_`，PNG/GIF 上忽略，与 OSS 一致）、
`format`（webp/avif/jpg/jpeg/png/gif，GIF / WebP 动图输出 WebP 时自动保留动画）、`auto-orient`、`rotate`、`interlace`（忽略）、`style/`（需要配置 `STYLES`）。
不支持的操作（`crop`、水印、`circle` 等）默认返回原图；`video/...` 返回 400。

## 实测摘要（AWS 东京区，合成测试图）
| 场景 | 首次（缓存未命中） |
|---|---|
| 缓存命中 | 0.02–0.04 s |
| JPG 2400×1600 → 宽 400 WebP | 0.16 s |
| JPG 1920×600 → 1920 WebP | 0.32 s |
| PNG 3000×2000（8.7 MB）→ 宽 1000 WebP | 0.86 s |
| JPG → 1920 AVIF | 12.3 s（1024 MB）/ 7.0 s（3008 MB） |
| 冷启动 | 约 +0.9 s |

## 已知限制
- 转换结果经 base64 后不能超过 6 MiB，即图片约 4.5 MB，超过返回 413；原图本身不受此限制。
- AVIF 大尺寸首次很慢，需预热或只在中小尺寸使用。
- OSS 的 `q_` 对 JPEG 是相对质量，这里按绝对质量处理。
- 视频截帧（`video/snapshot`）不支持。
- 函数配置（`STYLES`、`ALLOWED_WIDTHS`、`MAX_DIM`、`ON_UNSUPPORTED`）是常量，修改后要重新生成模板并更新栈。
