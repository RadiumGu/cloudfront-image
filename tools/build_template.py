#!/usr/bin/env python3
"""Build the oss-compat variant of the official DIT v8.1.3 Lambda template.

Usage (run with -I, the official template is downloaded data):
  python3 -I tools/build_template.py \
      official/v8.1.3/dynamic-image-transformation-for-amazon-cloudfront-lambda.template \
      function/oss-compat-request-modifier.js \
      template/dit-lambda-oss-compat.template

Changes (see docs/CHANGES.md):
  C1 viewer-request CloudFront Function code -> oss-compat-request-modifier.js (Fn::Sub ImageOriginIdParameter)
  C2 new parameter ImageHandlerMemorySizeParameter (default 1024 = official)
  C3 new parameter ManageApiGatewayAccountParameter (default Yes = official); No skips the
     account-wide API Gateway CloudWatch role setting (AWS::ApiGateway::Account) and its IAM role
  C4 new outputs for attaching to an existing distribution
The Lambda code, IAM policies and every other default stay as in the official template.
"""
import copy
import json
import sys

FUNC = "BackEndApigRequestModifierFunction400C4F08"
LAMBDA = "BackEndImageHandlerLambdaFunctionADEF7FF2"
APIGW_ACCOUNT = "BackEndImageHandlerCloudFrontApiGatewayLambdaLambdaRestApiAccountE5522E5D"
APIGW_CW_ROLE = "BackEndImageHandlerCloudFrontApiGatewayLambdaLambdaRestApiCloudWatchRole12575C4D"
REST_API = "BackEndImageHandlerCloudFrontApiGatewayLambdaLambdaRestApi5A77D109"
CACHE_POLICY = "BackEndCachePolicy1DCE9B1B"
ORIGIN_REQ_POLICY = "BackEndOriginRequestPolicy771345D7"
COND_APIG = "CommonResourcesDisableS3ObjectLambdaCondition017AC33C"
PLACEHOLDER = "${ImageOriginIdParameter}"
TAG = "oss-compat r1"
PSEUDO = {"AWS::Region", "AWS::AccountId", "AWS::StackName", "AWS::StackId", "AWS::URLSuffix",
          "AWS::Partition", "AWS::NoValue", "AWS::NotificationARNs"}


def build(official_path, func_path, out_path):
    with open(official_path, encoding="utf-8") as f:
        src = json.load(f)
    with open(func_path, encoding="utf-8") as f:
        code = f.read()

    # Guards for Fn::Sub and the CloudFront Functions limits
    assert code.count("${") == 1 and PLACEHOLDER in code, "function must contain exactly one ${ placeholder"
    assert code.isascii(), "function must be ASCII"
    assert len(code.replace(PLACEHOLDER, "x" * 64).encode()) <= 10240, "function > 10 KB"

    t = copy.deepcopy(src)
    R, P = t["Resources"], t["Parameters"]
    for name in (FUNC, LAMBDA, APIGW_ACCOUNT, APIGW_CW_ROLE, REST_API, CACHE_POLICY, ORIGIN_REQ_POLICY):
        assert name in R, "resource not found in official template: " + name

    t["Description"] = t["Description"] + " + " + TAG

    # C1
    R[FUNC]["Properties"]["FunctionCode"] = {"Fn::Sub": code}

    # C2
    P["ImageHandlerMemorySizeParameter"] = {
        "Type": "Number", "Default": 1024, "AllowedValues": [1024, 1536, 2048, 3008],
        "Description": "Memory (MB) of the image handler Lambda. Official template fixes 1024. "
                       "Raise if AVIF or large animated GIF requests are slow.",
    }
    R[LAMBDA]["Properties"]["MemorySize"] = {"Ref": "ImageHandlerMemorySizeParameter"}

    # C1 parameter
    P["ImageOriginIdParameter"] = {
        "Type": "String", "Default": "", "AllowedPattern": "^[A-Za-z0-9._-]{0,128}$",
        "Description": "Leave empty when the function runs on a behavior whose origin is the image API "
                       "(the stack's own distribution). Set to the origin ID of the image API origin when the "
                       "function is attached to an existing behavior that points at the S3 origin; image "
                       "requests are then switched to that origin and plain requests stay on S3.",
    }

    # C3
    P["ManageApiGatewayAccountParameter"] = {
        "Type": "String", "Default": "Yes", "AllowedValues": ["Yes", "No"],
        "Description": "Yes (official behaviour) sets the account-wide API Gateway CloudWatch Logs role for this "
                       "region to a role created by this stack. Choose No if the account already has one that "
                       "other APIs rely on.",
    }
    t["Conditions"]["OssCompatManageApiGatewayAccount"] = {
        "Fn::And": [{"Condition": COND_APIG}, {"Fn::Equals": [{"Ref": "ManageApiGatewayAccountParameter"}, "Yes"]}]
    }
    for name in (APIGW_ACCOUNT, APIGW_CW_ROLE):
        assert R[name].get("Condition") == COND_APIG
        R[name]["Condition"] = "OssCompatManageApiGatewayAccount"

    groups = t["Metadata"]["AWS::CloudFormation::Interface"]["ParameterGroups"]
    groups.append({"Label": {"default": TAG},
                   "Parameters": ["ImageOriginIdParameter", "ImageHandlerMemorySizeParameter",
                                  "ManageApiGatewayAccountParameter"]})

    # C4
    O = t["Outputs"]
    O["OssCompatRequestModifierFunctionArn"] = {
        "Condition": COND_APIG,
        "Description": "Viewer-request function to associate with the image behavior",
        "Value": {"Fn::GetAtt": [FUNC, "FunctionARN"]}}
    O["OssCompatCachePolicyId"] = {"Description": "Cache policy for the image behavior", "Value": {"Ref": CACHE_POLICY}}
    O["OssCompatOriginRequestPolicyId"] = {"Description": "Origin request policy for the image behavior",
                                         "Value": {"Ref": ORIGIN_REQ_POLICY}}
    O["OssCompatImageApiOriginDomain"] = {
        "Condition": COND_APIG,
        "Description": "Domain of the image API origin (origin path /image)",
        "Value": {"Fn::Join": ["", [{"Ref": REST_API}, ".execute-api.", {"Ref": "AWS::Region"}, ".amazonaws.com"]]}}

    problems = lint(t)
    if problems:
        raise SystemExit("lint failed:\n  " + "\n  ".join(problems))

    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(t, f, indent=1, ensure_ascii=True)
        f.write("\n")
    return src, t


def lint(t):
    """Minimal reference check: every Ref / GetAtt / Condition / DependsOn target exists."""
    params, res, conds = set(t["Parameters"]), set(t["Resources"]), set(t.get("Conditions", {}))
    out = []

    def walk(node, where):
        if isinstance(node, dict):
            for k, v in node.items():
                if k == "Ref" and isinstance(v, str) and v not in params | res | PSEUDO:
                    out.append(f"{where}: Ref {v}")
                elif k == "Fn::GetAtt":
                    target = v[0] if isinstance(v, list) else str(v).split(".")[0]
                    if target not in res:
                        out.append(f"{where}: GetAtt {target}")
                elif k == "Condition" and isinstance(v, str) and v not in conds:
                    out.append(f"{where}: Condition {v}")
                elif k == "Fn::Sub" and isinstance(v, str):
                    for var in __import__("re").findall(r"\$\{([^}!]+)\}", v):
                        if var.split(".")[0] not in params | res | PSEUDO:
                            out.append(f"{where}: Sub {var}")
                walk(v, where)
        elif isinstance(node, list):
            for v in node:
                walk(v, where)

    for name, r in t["Resources"].items():
        walk(r, name)
        deps = r.get("DependsOn", [])
        for d in [deps] if isinstance(deps, str) else deps:
            if d not in res:
                out.append(f"{name}: DependsOn {d}")
    walk(t.get("Outputs", {}), "Outputs")
    walk(t.get("Conditions", {}), "Conditions")
    return out


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    src, t = build(*sys.argv[1:])
    print("params added:", sorted(set(t["Parameters"]) - set(src["Parameters"])))
    print("outputs added:", sorted(set(t["Outputs"]) - set(src["Outputs"])))
    changed = [k for k in t["Resources"] if t["Resources"][k] != src["Resources"][k]]
    print("resources changed:", changed)
    print("resources added/removed:", sorted(set(t["Resources"]) ^ set(src["Resources"])))
    print("lint: ok, bytes:", len(json.dumps(t, indent=1)))
