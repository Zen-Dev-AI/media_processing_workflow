import { SubnetType, Vpc } from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';

/**
 * The deployed stage's network (add-staging-stage D2): two availability
 * zones, each with a public subnet (the load balancer and the Fargate tasks,
 * which reach the internet through their own public IPs) and an isolated
 * subnet with no route out (the database). No NAT gateways and no VPC
 * endpoints: security groups, not subnets, keep the tasks unreachable.
 */
export class StageNetwork extends Construct {
  readonly vpc: Vpc;

  constructor(scope: Construct, id: string) {
    super(scope, id);

    this.vpc = new Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: 'public', subnetType: SubnetType.PUBLIC, cidrMask: 24 },
        {
          name: 'isolated',
          subnetType: SubnetType.PRIVATE_ISOLATED,
          cidrMask: 24,
        },
      ],
      // Nothing uses the default security group. Restricting it would add a
      // custom-resource Lambda to a short-lived stage.
      restrictDefaultSecurityGroup: false,
    });
  }
}
