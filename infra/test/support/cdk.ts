import { App, Stack, type CfnElement } from 'aws-cdk-lib';
import type { Template } from 'aws-cdk-lib/assertions';
import type { IConstruct } from 'constructs';

/** A bare, environment-agnostic stack to test one construct in. */
export function testStack(): Stack {
  return new Stack(new App(), 'Test');
}

/** The CloudFormation logical ID of an L2 construct's main resource. */
export function logicalId(construct: IConstruct): string {
  return Stack.of(construct).getLogicalId(
    construct.node.defaultChild as CfnElement,
  );
}

export interface TemplateResource {
  Type: string;
  Properties: Record<string, unknown>;
  DeletionPolicy?: string;
}

/** The synthesized resource of an L2 construct, as it appears in the template. */
export function resourceOf(
  template: Template,
  construct: IConstruct,
): TemplateResource {
  const id = logicalId(construct);
  const resources = template.toJSON()['Resources'] as Record<
    string,
    TemplateResource
  >;
  const found = resources[id];
  if (!found) throw new Error(`No resource ${id} in the template`);
  return found;
}

/** `{ Fn::GetAtt: [<logical ID>, 'Arn'] }` for an L2 construct. */
export function arnOf(construct: IConstruct): unknown {
  return { 'Fn::GetAtt': [logicalId(construct), 'Arn'] };
}

/** The ARN pattern for keys under a prefix of a bucket, as CDK renders it. */
export function objectsArnOf(bucket: IConstruct, keyPattern: string): unknown {
  return { 'Fn::Join': ['', [arnOf(bucket), `/${keyPattern}`]] };
}
