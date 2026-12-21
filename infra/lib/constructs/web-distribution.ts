import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  Function as CloudFrontFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  OriginProtocolPolicy,
  OriginRequestPolicy,
  PriceClass,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import {
  LoadBalancerV2Origin,
  S3BucketOrigin,
} from 'aws-cdk-lib/aws-cloudfront-origins';
import type { ILoadBalancerV2 } from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { BucketDeployment, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { Construct } from 'constructs';

import { PrivateBucket } from './private-bucket.js';

/** The path the API is served under; the web build calls `/api`. */
export const API_PATH_PATTERN = '/api/*';

/**
 * Rewrites a request for a page (a path without a file extension) to
 * `/index.html`, so deep links load the SPA. Only on the web app's behavior:
 * `/api/*` never reaches it, so the API's own 404s stay JSON
 * (add-staging-stage D6).
 */
export const SPA_REWRITE_CODE = `function handler(event) {
  var request = event.request;
  if (!/\\.[A-Za-z0-9]+$/.test(request.uri)) {
    request.uri = '/index.html';
  }
  return request;
}`;

export interface WebDistributionProps {
  /** The API's load balancer, the origin for `/api/*`. */
  readonly apiLoadBalancer: ILoadBalancerV2;
  /** The built web app (`apps/web/dist/client`), uploaded on deploy. */
  readonly webBuildDir: string;
}

/**
 * The stage's one public HTTPS address (add-staging-stage D6): a CloudFront
 * distribution serving the web app from a private bucket at `/`, and the
 * API's load balancer at `/api/*`. One origin for both means no CORS for API
 * calls and a first-party refresh cookie.
 */
export class WebDistribution extends Construct {
  readonly distribution: Distribution;
  readonly bucket: PrivateBucket;
  /** `https://<id>.cloudfront.net`, the web app's origin. */
  readonly url: string;

  constructor(scope: Construct, id: string, props: WebDistributionProps) {
    super(scope, id);

    this.bucket = new PrivateBucket(this, 'Bucket');

    const spaRewrite = new CloudFrontFunction(this, 'SpaRewrite', {
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(SPA_REWRITE_CODE),
      comment: 'Serve index.html for SPA routes',
    });

    this.distribution = new Distribution(this, 'Distribution', {
      comment: 'Media processing web app and API',
      defaultRootObject: 'index.html',
      priceClass: PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(this.bucket),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: ResponseHeadersPolicy.SECURITY_HEADERS,
        functionAssociations: [
          {
            function: spaRewrite,
            eventType: FunctionEventType.VIEWER_REQUEST,
          },
        ],
      },
      additionalBehaviors: {
        [API_PATH_PATTERN]: {
          origin: new LoadBalancerV2Origin(props.apiLoadBalancer, {
            protocolPolicy: OriginProtocolPolicy.HTTP_ONLY,
            // Above the 15 s heartbeat on GET /api/job-events.
            readTimeout: Duration.seconds(60),
          }),
          viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: AllowedMethods.ALLOW_ALL,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          // Every header (Authorization), cookie and query string, but not
          // Host: the load balancer gets its own.
          originRequestPolicy:
            OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        },
      },
    });
    this.url = `https://${this.distribution.distributionDomainName}`;

    new BucketDeployment(this, 'Deploy', {
      sources: [Source.asset(props.webBuildDir)],
      destinationBucket: this.bucket,
      distribution: this.distribution,
      distributionPaths: ['/*'],
      memoryLimit: 512,
      // Owned by the stack, but the deploy Lambda's delete run recreates it
      // after CloudFormation removes it; `pnpm infra:destroy` deletes it.
      logGroup: new LogGroup(this, 'DeployLogs', {
        retention: RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
  }
}
