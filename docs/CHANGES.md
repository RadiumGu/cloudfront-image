# 改造说明（相对官方 v8.1.3 Lambda 模板）

- 基线：`official/v8.1.3/dynamic-image-transformation-for-amazon-cloudfront-lambda.template`（tag v8.1.3，校验和见同目录 `SHA256SUMS`）
- 产物：`template/dit-lambda-oss-compat.template`，由 `tools/build_template.py` 生成。不要手改产物，改函数或脚本后重新生成
- 版本：r2。r1 已在 AWS 东京区部署验证；r2 只扩展了动图规则（WebP 动图原图），本地测试和东京区实测都通过（WebP 动图缩放、只设质量、转 WebP 保留全部帧；静态 WebP 输出不变）

Lambda 代码（官方 `solutions-<region>` 桶里的代码包）、IAM 策略、其他参数和默认值都没改。

| 编号 | 改动 | 为什么 | 默认值是否保持官方行为 |
|---|---|---|---|
| C1 | viewer-request CloudFront Function 换成 `function/oss-compat-request-modifier.js` | 把 OSS `x-oss-process` 翻译成 Thumbor 路径，应用不用改 URL；可选按需切换回源 | 官方的 `Accept` 规范化和查询参数白名单保留；新增翻译只对带 `x-oss-process` 的请求生效 |
| C1 | 新参数 `ImageOriginIdParameter` | 函数挂到现有 S3 行为上时，填图片 API origin 的 ID，图片请求才会切过去 | 空值，不切换 |
| C2 | 新参数 `ImageHandlerMemorySizeParameter`（1024/1536/2048/3008） | 官方写死 1024；实测 AVIF 1920 宽 12.3 s（1024）对比 7.0 s（3008） | 1024 |
| C3 | 新参数 `ManageApiGatewayAccountParameter` | 官方模板会把该区域的 API Gateway 账号级 CloudWatch 日志角色改成自己的角色，影响同区域其他 API；账号里已有角色时选 No | Yes |
| C4 | 新输出 `OssCompatRequestModifierFunctionArn`、`OssCompatCachePolicyId`、`OssCompatOriginRequestPolicyId`、`OssCompatImageApiOriginDomain` | `UseExistingCloudFrontDistributionParameter=Yes` 时模板不会改现有 distribution，这些是手工挂接要用的 ID | 只是新增输出 |

## 函数翻译规则（OSS → Thumbor）

| OSS | Thumbor 路径 | 说明 |
|---|---|---|
| `resize,w_W` / `h_H` | `/Wx0/`、`/0xH/` | 等比 |
| `resize,m_lfit,w_W,h_H` | `/fit-in/WxH/` | 放进框内 |
| `resize,m_fill,w_W,h_H` | `/WxH/` | 覆盖后居中裁剪；只给一边时按正方形处理（与 OSS 一致） |
| `resize,m_pad,…,color_X` | `/fit-in/WxH/filters:fill(X)` | 默认白色 |
| `resize,m_fixed,w_W,h_H` | `/WxH/filters:stretch()` | 强制拉伸 |
| `resize,p_N` | `filters:proportion(N/100)` | 实测 p_30 正确 |
| `limit` 默认 1 | 自动加 `no_upscale()` | OSS 默认不放大；`limit_0` 时不加 |
| `quality,q_N` / `Q_N` | `filters:quality(N)` | 当前格式为 PNG/GIF 时忽略，与 OSS 一致（`SKIP_QUALITY_ON_LOSSLESS`） |
| `format,webp/avif/jpg/jpeg/png/gif` | `filters:format(…)` | 输出为 WebP 且原图是 GIF 或 WebP（含动图 WebP）时自动加 `animated(true)`，否则只剩第一帧；输出 JPEG/PNG/AVIF 不加，避免多帧拼成长图 |
| `auto-orient,1` | `filters:rotate()` | 按 EXIF 自动旋转 |
| `rotate,N` | `filters:rotate(N)` | |
| `interlace,1` | 忽略 | 无对应 |
| `style/名称` | 查 `STYLES` 表 | 默认空表，按需填写 |
| `video/…` | 返回 400 `x-image-error: video-not-supported` | 视频封面需上游预生成 |
| 其他（crop、circle、watermark、`m_mfit` 双边、`l_`/`s_` 等） | 按 `ON_UNSUPPORTED` 处理 | 默认 `original`：返回原图并记录日志；可改 `reject` |

限制：宽高超过 `MAX_DIM`（4096）、质量不在 1–100、比例不在 (0, 10] 时直接返回 400。`ALLOWED_WIDTHS` 可填允许的宽度档位（默认不限）。

## 已知限制
- 函数里的配置（`STYLES`、`ALLOWED_WIDTHS`、`ON_UNSUPPORTED` 等）是常量，改了要重新生成模板并更新栈。
- OSS 的 `q_` 是相对质量（JPEG 原图），这里按绝对质量处理，画质和体积会和 OSS 略有差异，需要用真实图片对比。
- 对象路径里如果有形如 `/800x600/` 的目录、或含 `fit-in`、`filters:`，官方 Thumbor 解析会误判，需要先确认目录命名。
- `aws cloudformation validate-template` 通过；构建脚本只做了引用完整性检查（未跑 cfn-lint）。
