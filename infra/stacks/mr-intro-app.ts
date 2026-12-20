import { App, CfnOutput, CfnParameter, Duration, RemovalPolicy, Stack, Tags } from 'aws-cdk-lib';
import { Certificate } from 'aws-cdk-lib/aws-certificatemanager';
import * as cf from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin, S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { ARecord, AaaaRecord, HostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3';
import { BucketDeployment, CacheControl, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { fileURLToPath } from 'node:url';
import { ACCOUNTS, DOMAINS, PRODUCTION_HOSTED_ZONE_ID } from './constants.ts';
import { BACKEND_DEPLOYMENTS } from '../../src/config/deployment.config.ts';

// Independently owned assets and DNS, packaged alongside the main site for production.
const app = new App();
const host = 'mr.' + DOMAINS.prod;
const stack = new Stack(app, 'OneHook-MrIntro-prod', {
  env: { account: ACCOUNTS.frontend, region: 'ap-south-1' },
  description: 'Public Mr.OneHook introduction and anonymous product questions',
});
Tags.of(stack).add('Project', 'OneHook');
Tags.of(stack).add('Environment', 'prod');
Tags.of(stack).add('Component', 'MrIntro');
const zone = HostedZone.fromHostedZoneAttributes(stack, 'Zone', {
  hostedZoneId: PRODUCTION_HOSTED_ZONE_ID,
  zoneName: DOMAINS.prod,
});
// The build role has no AWS lookup permissions. Resolve the existing certificate at deploy time.
const certificateArn = new CfnParameter(stack, 'CertificateArn', {
  type: 'String',
  description: 'Wildcard certificate from OneHook-Certificate-prod',
  allowedPattern: `arn:aws:acm:us-east-1:${ACCOUNTS.frontend}:certificate/[0-9a-fA-F-]{36}`,
}).valueAsString;
const storage = {
  blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
  encryption: BucketEncryption.S3_MANAGED,
  enforceSSL: true,
  removalPolicy: RemovalPolicy.RETAIN,
};
const bucket = new Bucket(stack, 'Site', {
  ...storage,
  versioned: true,
  lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(30) }],
});
const logBucket = new Bucket(stack, 'AccessLogs', {
  ...storage,
  objectOwnership: ObjectOwnership.OBJECT_WRITER,
  lifecycleRules: [{ expiration: Duration.days(30) }],
});
const headers = new cf.ResponseHeadersPolicy(stack, 'SiteHeaders', {
  securityHeadersBehavior: {
    contentSecurityPolicy: {
      contentSecurityPolicy:
        "default-src 'self'; frame-src https://www.youtube-nocookie.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      override: true,
    },
    contentTypeOptions: { override: true },
    frameOptions: { frameOption: cf.HeadersFrameOption.DENY, override: true },
    referrerPolicy: {
      referrerPolicy: cf.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
      override: true,
    },
    strictTransportSecurity: { accessControlMaxAge: Duration.days(365), override: true },
  },
  customHeadersBehavior: {
    customHeaders: [
      {
        header: 'Permissions-Policy',
        value: 'camera=(), microphone=(), geolocation=()',
        override: true,
      },
    ],
  },
});

// Only the anonymous product route may reach the API. CloudFront allows POST
// only as part of ALLOW_ALL, so reject everything else before the origin.
const route = '/api/public/product-chat';
const checkPost = new cf.Function(stack, 'PublicQuestion', {
  runtime: cf.FunctionRuntime.JS_2_0,
  code: cf.FunctionCode.fromInline(`
function handler(event) {
  var r = event.request;
  var contentType = r.headers['content-type'];
  if (r.uri !== '${route}' || r.method !== 'POST') return {statusCode: 405};
  if (!contentType || contentType.value.split(';')[0] !== 'application/json') return {statusCode: 415};
  if (r.headers.origin && r.headers.origin.value !== 'https://${host}') return {statusCode: 403};
  return r;
}
`),
});
// S3's private REST endpoint needs the full object key for a nested index.
const siteRoutes = new cf.Function(stack, 'SiteRoutes', {
  runtime: cf.FunctionRuntime.JS_2_0,
  code: cf.FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  if (request.uri === '/pricing' || request.uri === '/pricing/') request.uri = '/pricing/index.html';
  return request;
}
`),
});
const distribution = new cf.Distribution(stack, 'Intro', {
  comment: host,
  certificate: Certificate.fromCertificateArn(stack, 'Wildcard', certificateArn),
  domainNames: [host],
  defaultRootObject: 'index.html',
  minimumProtocolVersion: cf.SecurityPolicyProtocol.TLS_V1_2_2021,
  logBucket,
  logFilePrefix: 'cloudfront/',
  defaultBehavior: {
    origin: S3BucketOrigin.withOriginAccessControl(bucket),
    viewerProtocolPolicy: cf.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
    responseHeadersPolicy: headers,
    compress: true,
    functionAssociations: [
      { function: siteRoutes, eventType: cf.FunctionEventType.VIEWER_REQUEST },
    ],
  },
  additionalBehaviors: {
    [route]: {
      origin: new HttpOrigin(new URL(BACKEND_DEPLOYMENTS.gamma.chatbotUrl).hostname, {
        protocolPolicy: cf.OriginProtocolPolicy.HTTPS_ONLY,
        connectionAttempts: 1,
      }),
      viewerProtocolPolicy: cf.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cf.AllowedMethods.ALLOW_ALL,
      cachePolicy: cf.CachePolicy.CACHING_DISABLED,
      responseHeadersPolicy: headers,
      functionAssociations: [
        { function: checkPost, eventType: cf.FunctionEventType.VIEWER_REQUEST },
      ],
    },
  },
});
const files = new BucketDeployment(stack, 'Publish', {
  sources: [Source.asset(fileURLToPath(new URL('../../dist-infra/mr-onehook', import.meta.url)))],
  destinationBucket: bucket,
  cacheControl: [CacheControl.maxAge(Duration.minutes(5))],
  distribution,
  distributionPaths: ['/*'],
});
const record = {
  zone,
  recordName: host,
  target: RecordTarget.fromAlias(new CloudFrontTarget(distribution)),
};
new ARecord(stack, 'IPv4', record).node.addDependency(files);
new AaaaRecord(stack, 'IPv6', record).node.addDependency(files);
new CfnOutput(stack, 'URL', { value: 'https://' + host + '/' });
new CfnOutput(stack, 'DistributionId', { value: distribution.distributionId });
app.synth();
