import { Duration } from 'aws-cdk-lib';
import {
  type IVpc,
  Peer,
  Port,
  PrefixList,
  SecurityGroup,
  SubnetType,
} from 'aws-cdk-lib/aws-ec2';
import { ApplicationLoadBalancer } from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { Construct } from 'constructs';

/** AWS's managed prefix list of the addresses CloudFront connects to origins from. */
export const CLOUDFRONT_ORIGIN_PREFIX_LIST =
  'com.amazonaws.global.cloudfront.origin-facing';

export interface ApiLoadBalancerProps {
  readonly vpc: IVpc;
}

/**
 * A regular internet-facing Application Load Balancer for the API, in the
 * public subnets (add-staging-stage D2, D6). It accepts HTTP only from
 * CloudFront, which terminates HTTPS for the stage's one public address; a
 * request sent straight to its DNS name never connects. The API service adds
 * the listener and its target.
 */
export class ApiLoadBalancer extends Construct {
  readonly loadBalancer: ApplicationLoadBalancer;
  readonly securityGroup: SecurityGroup;

  constructor(scope: Construct, id: string, props: ApiLoadBalancerProps) {
    super(scope, id);

    this.securityGroup = new SecurityGroup(this, 'SecurityGroup', {
      vpc: props.vpc,
      description: 'API load balancer: HTTP from CloudFront only',
      allowAllOutbound: false,
    });
    const cloudFront = PrefixList.fromLookup(this, 'CloudFrontOrigins', {
      prefixListName: CLOUDFRONT_ORIGIN_PREFIX_LIST,
    });
    this.securityGroup.addIngressRule(
      Peer.prefixList(cloudFront.prefixListId),
      Port.tcp(80),
      'HTTP from CloudFront',
    );

    this.loadBalancer = new ApplicationLoadBalancer(this, 'LoadBalancer', {
      vpc: props.vpc,
      internetFacing: true,
      vpcSubnets: { subnetType: SubnetType.PUBLIC },
      securityGroup: this.securityGroup,
      // Above the API's 15 s heartbeat on GET /api/job-events.
      idleTimeout: Duration.seconds(60),
    });
  }
}
