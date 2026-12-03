#!/usr/bin/env python3
"""Generate the "mode 2" demo template: an S3-origin distribution (stand-in for an existing CDN)
whose default behavior carries the oss-compat function with IMAGE_ORIGIN_ID set, plus a second origin pointing
at the image API of the main DIT stack. Plain requests are served from S3; x-oss-process / Thumbor requests are
switched to the image API by cf.selectRequestOriginById().

usage: python3 -I tools/build_mode2_template.py function/oss-compat-request-modifier.js OUT
"""
import json
import sys

ORIGIN_ID = "image-api"


def main(func_path, out_path):
    code = open(func_path, encoding="utf-8").read()
    assert "${ImageOriginIdParameter}" in code
    code = code.replace("${ImageOriginIdParameter}", ORIGIN_ID)
    assert "${" not in code
    t = {
        "AWSTemplateFormatVersion": "2010-09-09",
        "Description": "Demo of attaching the oss-compat function to an existing S3 behavior (origin switch). Short-lived.",
        "Parameters": {
            "SourceBucket": {"Type": "String"},
            "ImageApiDomain": {"Type": "String", "Description": "OssCompatImageApiOriginDomain output of the DIT stack"},
            "CachePolicyId": {"Type": "String", "Description": "OssCompatCachePolicyId output"},
            "OriginRequestPolicyId": {"Type": "String", "Description": "OssCompatOriginRequestPolicyId output"},
        },
        "Resources": {
            "Oac": {"Type": "AWS::CloudFront::OriginAccessControl", "Properties": {"OriginAccessControlConfig": {
                "Name": {"Fn::Sub": "${AWS::StackName}-oac"}, "OriginAccessControlOriginType": "s3",
                "SigningBehavior": "always", "SigningProtocol": "sigv4"}}},
            "Fn": {"Type": "AWS::CloudFront::Function", "Properties": {
                "Name": {"Fn::Sub": "${AWS::StackName}-oss-compat"}, "AutoPublish": True,
                "FunctionConfig": {"Comment": "oss-compat r1, IMAGE_ORIGIN_ID=" + ORIGIN_ID, "Runtime": "cloudfront-js-2.0"},
                "FunctionCode": code}},
            "Dist": {"Type": "AWS::CloudFront::Distribution", "Properties": {"DistributionConfig": {
                "Enabled": True, "Comment": "oss-compat mode2 demo", "PriceClass": "PriceClass_200", "HttpVersion": "http2and3",
                "Origins": [
                    {"Id": "s3-images",
                     "DomainName": {"Fn::Sub": "${SourceBucket}.s3.${AWS::Region}.amazonaws.com"},
                     "S3OriginConfig": {"OriginAccessIdentity": ""},
                     "OriginAccessControlId": {"Fn::GetAtt": ["Oac", "Id"]}},
                    {"Id": ORIGIN_ID, "DomainName": {"Ref": "ImageApiDomain"}, "OriginPath": "/image",
                     "CustomOriginConfig": {"OriginProtocolPolicy": "https-only", "OriginSSLProtocols": ["TLSv1.2"]}},
                ],
                "DefaultCacheBehavior": {
                    "TargetOriginId": "s3-images", "ViewerProtocolPolicy": "redirect-to-https",
                    "AllowedMethods": ["GET", "HEAD"], "Compress": True,
                    "CachePolicyId": {"Ref": "CachePolicyId"}, "OriginRequestPolicyId": {"Ref": "OriginRequestPolicyId"},
                    "FunctionAssociations": [{"EventType": "viewer-request", "FunctionARN": {"Fn::GetAtt": ["Fn", "FunctionARN"]}}]},
            }}},
            "BucketPolicy": {"Type": "AWS::S3::BucketPolicy", "Properties": {"Bucket": {"Ref": "SourceBucket"}, "PolicyDocument": {
                "Version": "2012-10-17", "Statement": [{
                    "Sid": "AllowCloudFrontOACRead", "Effect": "Allow", "Principal": {"Service": "cloudfront.amazonaws.com"},
                    "Action": "s3:GetObject", "Resource": {"Fn::Sub": "arn:aws:s3:::${SourceBucket}/*"},
                    "Condition": {"StringEquals": {"AWS:SourceArn": {"Fn::Sub": "arn:aws:cloudfront::${AWS::AccountId}:distribution/${Dist}"}}}}]}}},
        },
        "Outputs": {"Domain": {"Value": {"Fn::GetAtt": ["Dist", "DomainName"]}}, "DistributionId": {"Value": {"Ref": "Dist"}}},
    }
    json.dump(t, open(out_path, "w"), indent=1)
    print("written", out_path, "function bytes", len(code.encode()))


if __name__ == "__main__":
    main(*sys.argv[1:])
