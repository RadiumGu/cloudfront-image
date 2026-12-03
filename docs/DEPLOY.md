# 部署说明（接入现有 CloudFront）

适用：模板 `template/dit-lambda-oss-compat.template`（r2）。推荐方式是把函数挂在现有的 S3 缓存行为上、按需切换回源（下称“模式 2”）。
生产环境的每一步写操作都应先经负责人确认。

## 0. 先确认
1. 原图所在的 S3 桶名和区域；栈必须部署在**同一区域**（模板会校验）。桶如果用 SSE-KMS，Lambda 角色还需要 `kms:Decrypt`（模板不含）。
2. 现有 CDN 的 distribution ID，以及图片请求走的是哪个缓存行为、回源是不是这个 S3 桶（OAC 还是 OAI）。
3. 该区域 API Gateway 账号级日志角色是否已经设置：
   `aws apigateway get-account --region <region> --query cloudwatchRoleArn`。已设置时，`ManageApiGatewayAccountParameter` 填 `No`。
4. 现有行为上是否已经挂了 viewer-request 函数。一个行为只能挂一个；已有的话，要把逻辑合并进 `oss-compat-request-modifier.js`。
5. 业务里用到的 OSS 处理参数清单，对照 `CHANGES.md` 的翻译规则，确认没有落在“不支持”里的高频用法；有 `style/` 的要补 `STYLES`。

## 1. 部署栈（不改现有 CDN）
模板超过 51,200 字节，需要先上传到 S3。

```bash
aws s3 cp template/dit-lambda-oss-compat.template s3://<artifact-bucket>/
aws cloudformation create-stack --region <region> --stack-name <name> --capabilities CAPABILITY_IAM \
  --template-url https://<artifact-bucket>.s3.<region>.amazonaws.com/dit-lambda-oss-compat.template \
  --parameters \
    ParameterKey=SourceBucketsParameter,ParameterValue=<source-bucket> \
    ParameterKey=UseExistingCloudFrontDistributionParameter,ParameterValue=Yes \
    ParameterKey=ExistingCloudFrontDistributionIdParameter,ParameterValue=<existing-distribution-id> \
    ParameterKey=ImageOriginIdParameter,ParameterValue=image-api \
    ParameterKey=DeployDemoUIParameter,ParameterValue=No \
    ParameterKey=AutoWebPParameter,ParameterValue=No \
    ParameterKey=ManageApiGatewayAccountParameter,ParameterValue=<Yes|No> \
    ParameterKey=ImageHandlerMemorySizeParameter,ParameterValue=<1024|2048|3008>
```

- `UseExistingCloudFrontDistributionParameter=Yes` 时模板只校验 distribution 存在，**不会改它**；函数、缓存策略、回源请求策略照常创建。
- `ImageOriginIdParameter` 是第 2 步里新增 origin 的 ID，两处必须一致（示例用 `image-api`）。
- `EnableSignatureParameter` 保持 `No`：OSS 写法的 URL 不带签名，开启后处理请求都会失败。
- 内存建议：只用 WebP/JPEG 时 1024 足够；大尺寸 AVIF 用 3008（1920 宽 AVIF 从 12.3 s 降到 7.0 s，单次费用约 1.7 倍）。

栈输出里要用到：`OssCompatImageApiOriginDomain`、`OssCompatRequestModifierFunctionArn`、`OssCompatCachePolicyId`、`OssCompatOriginRequestPolicyId`。

## 2. 改现有 distribution
1. **新增 origin**：域名填 `OssCompatImageApiOriginDomain`，origin path 填 `/image`，协议 HTTPS only，origin ID 填 `image-api`。建议开启 Origin Shield。
2. **图片所在的缓存行为**（回源仍是 S3，不改）：
   - viewer-request 函数：关联 `OssCompatRequestModifierFunctionArn`。
   - 缓存策略：用 `OssCompatCachePolicyId`（全部查询串进缓存键），或在现有策略里加上全部查询串。
   - 回源请求策略：用 `OssCompatOriginRequestPolicyId`（转发 `origin`、`accept` 和查询串）。
3. 等 distribution 状态变成 Deployed（几分钟）。

`examples/mode2-existing-s3-behavior.template` 是同样结构的一个完整示例（S3 OAC 回源、桶策略带 `AWS:SourceArn` 条件），可用于测试环境。

效果（已验证）：不带参数的请求仍由 S3 直接返回，不经过 Lambda，也不受 6 MB 限制；
带 `x-oss-process`、Thumbor 路径或官方查询参数的请求切到图片 API，结果在 CloudFront 缓存。

回退：把行为上的函数关联去掉（或恢复原来的函数），并恢复原来的缓存策略和回源请求策略；栈本身可以保留或删除。

## 3. 验证
- 原图不带参数：逐字节等于 S3 原图，响应头 `server: AmazonS3`。
- `?x-oss-process=image/resize,w_400/format,webp/quality,q_90`：`image/webp`，宽 400；第二次请求 `x-cache: Hit`。
- `?x-oss-process=image/resize,p_30`：尺寸为原图 30%。
- GIF 转 WebP：输出仍是动画。
- `video/snapshot`：返回 400。
- 与 OSS 同 URL 的输出对比尺寸、格式、体积和观感。

## 4. 上线前的运维项
- AVIF 大尺寸首次请求要几秒，上线前预热（逐个请求一遍各尺寸）。
- 转换结果默认 `Cache-Control: max-age=31536000`（原图有 `Cache-Control` 元数据时沿用）；原图同名覆盖后旧结果会继续返回，更新图片请换文件名，或发起 CloudFront 失效。
- 防滥用：函数里有尺寸上限；需要更严时在 `ALLOWED_WIDTHS` 填档位，或加 WAF 限速。
- API Gateway 地址本身是公网可访问的（官方设计，只能读取配置的源桶）。如需只允许经 CloudFront 访问，可加 WAF 或在 origin 上加自定义头校验，属于额外改造。
- 方案默认发送匿名使用统计（模板 `Mappings.Solution.Config.AnonymousUsage`），如有要求可改为 `No` 后重新生成模板。
