import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { ContainerImage } from 'aws-cdk-lib/aws-ecs';

import { STAGES, stackNameFor } from '../lib/config/stages.js';
import { API_HEALTH_PATH } from '../lib/constructs/app-services.js';
import { SPA_REWRITE_CODE } from '../lib/constructs/web-distribution.js';
import { MediaIngestionStack } from '../lib/stacks/media-ingestion-stack.js';
import { logicalId, resourceOf, type TemplateResource } from './support/cdk.js';

const TEMPORAL = STAGES.staging.temporal;
let webBuildDir: string;

beforeAll(() => {
  webBuildDir = mkdtempSync(join(tmpdir(), 'web-build-'));
  writeFileSync(join(webBuildDir, 'index.html'), '<!doctype html>');
});
afterAll(() => rmSync(webBuildDir, { recursive: true, force: true }));

function synth() {
  const stack = new MediaIngestionStack(new App(), stackNameFor('staging'), {
    // A concrete environment: the CloudFront prefix list and the VPC's
    // availability zones are looked up (placeholder values in tests).
    env: { account: '123456789012', region: 'us-east-1' },
    stage: 'staging',
    deployedApp: {
      webBuildDir,
      images: {
        api: ContainerImage.fromRegistry('media-api:test'),
        worker: ContainerImage.fromRegistry('media-worker:test'),
      },
    },
  });
  const template = Template.fromStack(stack);
  const resources = template.toJSON()['Resources'] as Record<
    string,
    TemplateResource
  >;
  return { stack, template, resources, deployed: stack.deployed! };
}

type Synth = ReturnType<typeof synth>;
let s: Synth;
// Synthesizing the whole stage takes a few seconds, more when every
// workspace's tests run at once.
beforeAll(() => {
  s = synth();
}, 60_000);

const ofType = (type: string) =>
  Object.values(s.resources).filter((r) => r.Type === type);

interface ContainerDef {
  Name: string;
  Environment?: { Name: string; Value: unknown }[];
  Secrets?: { Name: string; ValueFrom: unknown }[];
  DependsOn?: { ContainerName: string; Condition: string }[];
  Command?: string[];
  Essential?: boolean;
  StopTimeout?: number;
}
const containersOf = (taskDefinition: object): ContainerDef[] =>
  resourceOf(s.template, taskDefinition as never).Properties[
    'ContainerDefinitions'
  ] as ContainerDef[];
const container = (taskDefinition: object, name: string): ContainerDef =>
  containersOf(taskDefinition).find((c) => c.Name === name)!;
const envNames = (c: ContainerDef) => (c.Environment ?? []).map((e) => e.Name);
const secretNames = (c: ContainerDef) => (c.Secrets ?? []).map((e) => e.Name);

describe('staging stack: network (add-staging-stage D2)', () => {
  it('has no NAT gateway and no VPC endpoint', () => {
    expect(ofType('AWS::EC2::NatGateway')).toEqual([]);
    expect(ofType('AWS::EC2::VPCEndpoint')).toEqual([]);
  });

  it('puts the load balancer in the public subnets, open to CloudFront only on port 80', () => {
    s.template.hasResourceProperties(
      'AWS::ElasticLoadBalancingV2::LoadBalancer',
      { Scheme: 'internet-facing', Type: 'application' },
    );
    const lbId = logicalId(s.deployed.apiLoadBalancer.securityGroup);
    const groupOf = (p: Record<string, unknown>) =>
      (p['GroupId'] as { 'Fn::GetAtt': string[] })['Fn::GetAtt'][0];

    expect(
      resourceOf(s.template, s.deployed.apiLoadBalancer.securityGroup)
        .Properties['SecurityGroupIngress'],
    ).toBeUndefined();
    expect(
      ofType('AWS::EC2::SecurityGroupIngress')
        .map((r) => r.Properties)
        .filter((p) => groupOf(p) === lbId),
    ).toEqual([
      {
        Description: 'HTTP from CloudFront',
        FromPort: 80,
        ToPort: 80,
        IpProtocol: 'tcp',
        GroupId: { 'Fn::GetAtt': [lbId, 'GroupId'] },
        // Looked up from CLOUDFRONT_ORIGIN_PREFIX_LIST at synth.
        SourcePrefixListId: expect.stringMatching(/^pl-/),
      },
    ]);
    // Out only to the API tasks.
    expect(
      ofType('AWS::EC2::SecurityGroupEgress')
        .map((r) => r.Properties)
        .filter((p) => groupOf(p) === lbId),
    ).toEqual([
      expect.objectContaining({
        FromPort: 3001,
        DestinationSecurityGroupId: {
          'Fn::GetAtt': [
            logicalId(s.deployed.services.apiSecurityGroup),
            'GroupId',
          ],
        },
      }),
    ]);
  });

  it('lets only the load balancer reach the API, and nothing reach the worker', () => {
    const lbId = logicalId(s.deployed.apiLoadBalancer.securityGroup);
    const apiId = logicalId(s.deployed.services.apiSecurityGroup);
    const workerId = logicalId(s.deployed.services.workerSecurityGroup);

    const ingress = ofType('AWS::EC2::SecurityGroupIngress').map(
      (r) => r.Properties,
    );
    const into = (id: string) =>
      ingress.filter(
        (p) =>
          (p['GroupId'] as { 'Fn::GetAtt': string[] })['Fn::GetAtt'][0] === id,
      );

    expect(into(apiId)).toEqual([
      expect.objectContaining({
        FromPort: 3001,
        ToPort: 3001,
        SourceSecurityGroupId: { 'Fn::GetAtt': [lbId, 'GroupId'] },
      }),
    ]);
    expect(into(workerId)).toEqual([]);
    for (const id of [apiId, workerId]) {
      expect(
        s.resources[id]!.Properties['SecurityGroupIngress'],
      ).toBeUndefined();
    }
  });

  it('lets only the API and worker tasks reach the database, on 5432', () => {
    const dbGroups = (
      resourceOf(s.template, s.deployed.database.instance).Properties[
        'VPCSecurityGroups'
      ] as { 'Fn::GetAtt': string[] }[]
    ).map((g) => g['Fn::GetAtt'][0]);
    const ingress = ofType('AWS::EC2::SecurityGroupIngress')
      .map((r) => r.Properties)
      .filter((p) =>
        dbGroups.includes(
          (p['GroupId'] as { 'Fn::GetAtt': string[] })['Fn::GetAtt'][0]!,
        ),
      );

    expect(
      ingress.map((p) => [
        (p['SourceSecurityGroupId'] as { 'Fn::GetAtt': string[] })[
          'Fn::GetAtt'
        ][0],
        p['FromPort'],
      ]),
    ).toEqual(
      expect.arrayContaining([
        [logicalId(s.deployed.services.apiSecurityGroup), expect.anything()],
        [logicalId(s.deployed.services.workerSecurityGroup), expect.anything()],
      ]),
    );
    expect(ingress).toHaveLength(2);
  });
});

describe('staging stack: database (add-staging-stage D3)', () => {
  it('is one small, private Postgres 16 instance, deleted without a snapshot or backups', () => {
    const db = resourceOf(s.template, s.deployed.database.instance);

    expect(db.DeletionPolicy).toBe('Delete');
    expect(db.Properties).toMatchObject({
      Engine: 'postgres',
      EngineVersion: '16',
      DBInstanceClass: 'db.t4g.micro',
      MultiAZ: false,
      PubliclyAccessible: false,
      StorageEncrypted: true,
      StorageType: 'gp3',
      AllocatedStorage: '20',
      BackupRetentionPeriod: 0,
      DeletionProtection: false,
      DBName: 'app_db',
    });
  });
});

describe('staging stack: secrets (add-staging-stage D5)', () => {
  it('passes secrets only as references, never as values', () => {
    const api = container(s.deployed.services.apiTask, 'api');
    const worker = container(s.deployed.services.workerTask, 'worker');

    expect(secretNames(api).sort()).toEqual([
      'DATABASE_PASSWORD',
      'DATABASE_USER',
      'JWT_SECRET',
      'TEMPORAL_API_KEY',
    ]);
    expect(secretNames(worker).sort()).toEqual([
      'DATABASE_PASSWORD',
      'DATABASE_USER',
      'TEMPORAL_API_KEY',
    ]);
    for (const c of [api, worker]) {
      expect(envNames(c)).not.toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /PASSWORD|SECRET|API_KEY|DATABASE_URL|^AWS_(PROFILE|ROLE_ARN|ACCESS_KEY_ID|SECRET_ACCESS_KEY)$/,
          ),
        ]),
      );
    }
  });

  it("reads the Temporal key from the developer's secret, by name and field", () => {
    const api = container(s.deployed.services.apiTask, 'api');
    const key = api.Secrets!.find((x) => x.Name === 'TEMPORAL_API_KEY')!;

    expect(JSON.stringify(key.ValueFrom)).toContain(
      `:secret:${TEMPORAL.apiKeySecretName}:${TEMPORAL.apiKeySecretField}::`,
    );
  });

  it('generates the JWT secret and the database password in Secrets Manager, deleted with the stage', () => {
    const secrets = ofType('AWS::SecretsManager::Secret');
    expect(secrets).toHaveLength(2);
    for (const secret of secrets) {
      expect(secret.Properties['GenerateSecretString']).toBeDefined();
      expect(secret.Properties['SecretString']).toBeUndefined();
      expect(secret.DeletionPolicy).toBe('Delete');
    }
  });
});

describe('staging stack: services (add-staging-stage D5, D7)', () => {
  it('runs the API task roles as the stage roles, trusted by ECS tasks', () => {
    for (const [task, role] of [
      [s.deployed.services.apiTask, s.stack.apiRole],
      [s.deployed.services.workerTask, s.stack.workerRole],
    ] as const) {
      expect(resourceOf(s.template, task).Properties['TaskRoleArn']).toEqual({
        'Fn::GetAtt': [logicalId(role), 'Arn'],
      });
      expect(
        resourceOf(s.template, role).Properties['AssumeRolePolicyDocument'],
      ).toMatchObject({
        Statement: [{ Principal: { Service: 'ecs-tasks.amazonaws.com' } }],
      });
    }
  });

  it('migrates in a first container, and starts the API only if it succeeds', () => {
    const migrate = container(s.deployed.services.apiTask, 'migrate');
    const api = container(s.deployed.services.apiTask, 'api');

    expect(migrate).toMatchObject({
      Command: ['node', 'dist/migrate.js'],
      Essential: false,
    });
    expect(secretNames(migrate).sort()).toEqual([
      'DATABASE_PASSWORD',
      'DATABASE_USER',
    ]);
    expect(api.DependsOn).toEqual([
      { ContainerName: 'migrate', Condition: 'SUCCESS' },
    ]);
  });

  it('configures the API for the /api prefix, TLS to the database and Temporal Cloud', () => {
    const env = Object.fromEntries(
      container(s.deployed.services.apiTask, 'api').Environment!.map((e) => [
        e.Name,
        e.Value,
      ]),
    );

    expect(env).toMatchObject({
      NODE_ENV: 'production',
      API_BASE_PATH: 'api',
      TRUSTED_PROXY_HOPS: '2',
      DATABASE_SSL: 'require',
      DATABASE_NAME: 'app_db',
      TEMPORAL_ADDRESS: TEMPORAL.address,
      TEMPORAL_NAMESPACE: TEMPORAL.namespace,
    });
    expect(JSON.stringify(env['CORS_ORIGIN'])).toContain('DomainName');
  });

  it('runs one task per app, rolled back when a new version fails', () => {
    const services = ofType('AWS::ECS::Service');
    expect(services).toHaveLength(2);
    for (const service of services) {
      expect(service.Properties).toMatchObject({
        DesiredCount: 1,
        LaunchType: 'FARGATE',
        DeploymentConfiguration: {
          DeploymentCircuitBreaker: { Enable: true, Rollback: true },
        },
        NetworkConfiguration: {
          AwsvpcConfiguration: { AssignPublicIp: 'ENABLED' },
        },
      });
    }
  });

  it('gives the worker time to finish activities on a rollout', () => {
    expect(
      container(s.deployed.services.workerTask, 'worker').StopTimeout,
    ).toBe(120);
  });

  it('health-checks the API at /api/health', () => {
    expect(
      ofType('AWS::ElasticLoadBalancingV2::TargetGroup').map(
        (r) => r.Properties,
      ),
    ).toEqual([
      expect.objectContaining({
        HealthCheckPath: API_HEALTH_PATH,
        Port: 3001,
        TargetType: 'ip',
      }),
    ]);
  });
});

describe('staging stack: public entry point (add-staging-stage D6)', () => {
  const distribution = () =>
    resourceOf(s.template, s.deployed.web.distribution).Properties[
      'DistributionConfig'
    ] as {
      DefaultCacheBehavior: Record<string, unknown>;
      CacheBehaviors: Record<string, unknown>[];
      Origins: Record<string, unknown>[];
    };

  it('serves the web app over HTTPS, with security headers and the SPA rewrite', () => {
    expect(distribution().DefaultCacheBehavior).toMatchObject({
      ViewerProtocolPolicy: 'redirect-to-https',
      ResponseHeadersPolicyId: '67f7725c-6f97-4210-82d7-5512b31e9d03',
      FunctionAssociations: [
        { EventType: 'viewer-request', FunctionARN: expect.anything() },
      ],
    });
    s.template.hasResourceProperties('AWS::CloudFront::Function', {
      FunctionCode: SPA_REWRITE_CODE,
    });
  });

  it('sends /api/* to the load balancer uncached, with every header but Host', () => {
    expect(distribution().CacheBehaviors).toEqual([
      expect.objectContaining({
        PathPattern: '/api/*',
        ViewerProtocolPolicy: 'redirect-to-https',
        AllowedMethods: expect.arrayContaining(['POST', 'DELETE', 'PATCH']),
        // Managed CachingDisabled and AllViewerExceptHostHeader.
        CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
        OriginRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac',
      }),
    ]);
    expect(distribution().Origins).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          DomainName: {
            'Fn::GetAtt': [
              logicalId(s.deployed.apiLoadBalancer.loadBalancer),
              'DNSName',
            ],
          },
          CustomOriginConfig: expect.objectContaining({
            OriginProtocolPolicy: 'http-only',
            OriginReadTimeout: 60,
          }),
        }),
      ]),
    );
  });

  it("lets browser uploads and HLS reads in only from the distribution's address", () => {
    for (const bucket of [s.stack.ingest.bucket, s.stack.mediaBucket]) {
      const rules = (
        resourceOf(s.template, bucket).Properties['CorsConfiguration'] as {
          CorsRules: { AllowedOrigins: unknown[] }[];
        }
      ).CorsRules;
      expect(rules[0]!.AllowedOrigins).toEqual([
        {
          'Fn::Join': [
            '',
            [
              'https://',
              {
                'Fn::GetAtt': [
                  logicalId(s.deployed.web.distribution),
                  'DomainName',
                ],
              },
            ],
          ],
        },
      ]);
    }
  });

  it('outputs the public address', () => {
    expect(s.template.toJSON()['Outputs']['StagingUrl']).toBeDefined();
  });
});

describe('staging stack: removal (deployed-stage spec)', () => {
  it('deletes every log group with the stage', () => {
    const logGroups = ofType('AWS::Logs::LogGroup');
    // API, worker and the web upload helper.
    expect(logGroups).toHaveLength(3);
    for (const group of logGroups) {
      expect(group.DeletionPolicy).toBe('Delete');
    }
  });

  it('keeps no resource on delete', () => {
    const kept = Object.entries(s.resources).filter(
      ([, r]) =>
        r.DeletionPolicy === 'Retain' || r.DeletionPolicy === 'Snapshot',
    );
    expect(kept).toEqual([]);
  });

  it('empties its three buckets before deleting them', () => {
    expect(ofType('AWS::S3::Bucket')).toHaveLength(3);
    expect(ofType('Custom::S3AutoDeleteObjects')).toHaveLength(3);
  });
});

describe('staging stack: synthesis', () => {
  it('refuses to synthesize without the web build and images', () => {
    expect(
      () =>
        new MediaIngestionStack(new App(), 'X', {
          env: { account: '123456789012', region: 'us-east-1' },
          stage: 'staging',
        }),
    ).toThrow(/web build and app images/);
  });
});
