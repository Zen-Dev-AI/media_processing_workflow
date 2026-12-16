import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import {
  InstanceClass,
  InstanceSize,
  InstanceType,
  type IVpc,
  SubnetType,
} from 'aws-cdk-lib/aws-ec2';
import {
  Credentials,
  DatabaseInstance,
  DatabaseInstanceEngine,
  PostgresEngineVersion,
  StorageType,
} from 'aws-cdk-lib/aws-rds';
import type { ISecret } from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';

export const DATABASE_NAME = 'app_db';

export interface StageDatabaseProps {
  readonly vpc: IVpc;
}

/**
 * The deployed stage's Postgres (add-staging-stage D3): one small RDS
 * PostgreSQL 16 instance in the isolated subnets. It holds test data only,
 * so destroying the stage deletes it with no final snapshot and no backups.
 * The apps' security groups are let in by the stack.
 */
export class StageDatabase extends Construct {
  readonly instance: DatabaseInstance;
  /** Generated credentials: JSON with `username`, `password`, `host`, ... */
  readonly secret: ISecret;

  constructor(scope: Construct, id: string, props: StageDatabaseProps) {
    super(scope, id);

    this.instance = new DatabaseInstance(this, 'Instance', {
      engine: DatabaseInstanceEngine.postgres({
        version: PostgresEngineVersion.VER_16,
      }),
      instanceType: InstanceType.of(InstanceClass.T4G, InstanceSize.MICRO),
      vpc: props.vpc,
      vpcSubnets: { subnetType: SubnetType.PRIVATE_ISOLATED },
      publiclyAccessible: false,
      multiAz: false,
      allocatedStorage: 20,
      storageType: StorageType.GP3,
      storageEncrypted: true,
      databaseName: DATABASE_NAME,
      credentials: Credentials.fromGeneratedSecret('app'),
      backupRetention: Duration.days(0),
      deleteAutomatedBackups: true,
      deletionProtection: false,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    this.secret = this.instance.secret!;
  }
}
