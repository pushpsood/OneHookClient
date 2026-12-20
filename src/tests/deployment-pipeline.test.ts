import { existsSync, readFileSync } from 'node:fs';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { FrontendPipelineStack } from '../../infra/pipeline/frontend-pipeline-stack';

const root = new URL('../../', import.meta.url);
const ci = readFileSync(new URL('.github/workflows/ci.yml', root), 'utf8');
const verify = readFileSync(new URL('infra/pipeline/buildspecs/verify.yml', root), 'utf8');
const smoke = readFileSync(
  new URL('infra/pipeline/buildspecs/smoke.yml', root),
  'utf8'
);
const productionBuild = readFileSync(
  new URL('infra/pipeline/buildspecs/production-build.yml', root),
  'utf8'
);
const productionDeploy = readFileSync(
  new URL('infra/pipeline/buildspecs/production-deploy.yml', root),
  'utf8'
);
const sourceConfig = readFileSync(new URL('src/config/deployment.config.ts', root), 'utf8');

function synthPipeline(): Record<string, unknown> {
  const app = new App();
  const stack = new FrontendPipelineStack(app, 'TestPipeline', {
    env: { account: '851725215059', region: 'ap-south-1' },
  });
  return Template.fromStack(stack).toJSON() as Record<string, unknown>;
}

function resourcesOf(
  template: Record<string, unknown>,
  resourceType: string
): Array<[string, Record<string, unknown>]> {
  const resources = template.Resources as Record<string, Record<string, unknown>>;
  return Object.entries(resources).filter(([, resource]) => resource.Type === resourceType);
}

describe('AWS-native frontend deployment pipeline', () => {
  it('uses a superseded V2 pipeline with direct production build and AWS production approval', () => {
    const template = synthPipeline();
    const [, pipeline] = resourcesOf(template, 'AWS::CodePipeline::Pipeline')[0];
    const properties = pipeline.Properties as Record<string, unknown>;
    const stages = properties.Stages as Array<Record<string, unknown>>;

    expect(properties.PipelineType).toBe('V2');
    // SUPERSEDED so a burst of pushes collapses into one approval of the latest
    // commit, instead of forcing the approver to approve every commit one by one.
    expect(properties.ExecutionMode).toBe('SUPERSEDED');
    expect(stages.map((stage) => stage.Name)).toEqual([
      'Source',
      'Verify',
      'BuildProduction',
      'ApproveProduction',
      'DeployProduction',
      'SmokeProduction',
    ]);

    // BuildProduction can rely on Verify only when both consume the same source.
    for (const stage of [stages[1], stages[2]]) {
      expect(stage.Actions).toMatchObject([{ InputArtifacts: [{ Name: 'Source' }] }]);
    }

    const approvalAction = (stages[3].Actions as Array<Record<string, unknown>>)[0];
    const actionType = approvalAction.ActionTypeId as Record<string, unknown>;
    expect(actionType.Category).toBe('Approval');
    expect(actionType.Provider).toBe('Manual');
    // Both sites must pass through the same approval, with no source checkout at deploy time.
    expect(stages[2].Actions).toMatchObject([{ OutputArtifacts: [{ Name: 'ProductionAssembly' }] }]);
    expect(stages[4].Actions).toMatchObject([{ InputArtifacts: [{ Name: 'ProductionAssembly' }] }]);
    expect(stages[5].Actions).toMatchObject([{ InputArtifacts: [{ Name: 'Source' }] }]);
  }, 15_000);

  it('fetches only pushpsood/OneHookClient main through the CDK-managed connection', () => {
    const template = synthPipeline();
    const [, connection] = resourcesOf(template, 'AWS::CodeConnections::Connection')[0];
    expect(connection.Properties).toMatchObject({
      ConnectionName: 'OneHookClient-GitHub',
      ProviderType: 'GitHub',
    });

    const [, pipeline] = resourcesOf(template, 'AWS::CodePipeline::Pipeline')[0];
    const stages = (pipeline.Properties as { Stages: Array<Record<string, unknown>> }).Stages;
    const sourceAction = (stages[0].Actions as Array<Record<string, unknown>>)[0];
    expect(sourceAction.Configuration).toMatchObject({
      FullRepositoryId: 'pushpsood/OneHookClient',
      BranchName: 'main',
      DetectChanges: true,
    });

    const policies = resourcesOf(template, 'AWS::IAM::Policy');
    const sourcePolicy = policies.find(([id]) => id.includes('SourceActionRoleDefaultPolicy'))?.[1];
    const sourcePolicyJson = JSON.stringify(sourcePolicy);
    expect(sourcePolicyJson).toContain('codeconnections:UseConnection');
    expect(sourcePolicyJson).toContain('codestar-connections:UseConnection');
    expect(sourcePolicyJson).toContain('GitHubConnection');
    expect(sourcePolicyJson).not.toContain('"Effect":"Deny"');
    expect(sourcePolicyJson).not.toContain('"Resource":"*"');

    const sourceRole = resourcesOf(template, 'AWS::IAM::Role').find(([id]) =>
      id.includes('SourceActionRole')
    )?.[1];
    const sourceTrust = JSON.stringify(
      (sourceRole?.Properties as Record<string, unknown>)?.AssumeRolePolicyDocument
    );
    expect(sourceTrust).toContain('PipelineRole');
    expect(sourceTrust).not.toContain('codepipeline.amazonaws.com');
  }, 15_000);

  it('limits build and deployment projects to their exact CDK bootstrap roles', () => {
    const template = synthPipeline();
    const policies = resourcesOf(template, 'AWS::IAM::Policy');
    const policyJson = (name: string): string => {
      const policy = policies.find(([id]) => id.includes(`${name}RoleDefaultPolicy`))?.[1];
      expect(policy).toBeTruthy();
      return JSON.stringify(policy);
    };

    const productionBuildPolicy = policyJson('ProductionBuild');
    expect(productionBuildPolicy).not.toContain('sts:AssumeRole');
    expect(productionBuildPolicy).not.toContain('cdk-hnb659fds');
    expect(productionBuildPolicy).not.toContain('627367419734');

    const productionDeployPolicy = policyJson('ProductionDeploy');
    for (const region of ['ap-south-1', 'us-east-1']) {
      expect(productionDeployPolicy).toContain(`deploy-role-851725215059-${region}`);
      expect(productionDeployPolicy).toContain(`file-publishing-role-851725215059-${region}`);
    }
    expect(productionDeployPolicy).not.toContain('lookup-role');
    expect(productionDeployPolicy).not.toContain('image-publishing');
    expect(productionDeployPolicy).not.toContain('627367419734');
    expect(productionDeployPolicy).not.toContain('cdk-*');
  }, 15_000);

  it('keeps PR checks on GitHub and runs the merged suite once in Verify', () => {
    expect(ci).toContain('pull_request:');
    expect(ci).toContain('branches: [main, develop]');
    expect(ci).toContain('run: npm run lint');
    expect(ci).toContain('run: npm run telemetry:contract');
    expect(ci).toContain('run: npm test');

    // --full-suite runs the catalog check followed by npm test, including telemetry.
    const npmCommands = (spec: string) =>
      spec
        .split('\n')
        .map((line) => line.trim().replace(/^- /, ''))
        .filter((line) => line.startsWith('npm '));

    expect(npmCommands(verify)).toEqual([
      'npm --version',
      'npm ci',
      'npm run lint',
      'npm run telemetry:contract -- --full-suite',
    ]);
    expect(npmCommands(productionBuild)).toEqual([
      'npm ci',
      'npm --ignore-scripts run build:prod',
      'npm --ignore-scripts run build:mr',
    ]);
    expect(productionBuild).not.toMatch(/vitest|telemetry-contract\.mjs/);
  });

  it('builds and synthesizes before approval, then deploys the exact assembly without rebuilding', () => {
    for (const strictBuildspec of [smoke, productionBuild, productionDeploy]) {
      expect(strictBuildspec).toContain('shell: bash');
      expect(strictBuildspec).toContain('set -euo pipefail');
    }

    expect(sourceConfig).toContain("apiBaseUrl: 'https://api.gamma.onehook.club'");
    expect(sourceConfig).toContain(
      "graphqlUrl: 'https://graphql.api.gamma.onehook.club/graphql'"
    );
    expect(productionBuild).toContain('https://api.gamma.onehook.club');
    expect(productionBuild).toContain('https://graphql.api.gamma.onehook.club/graphql');
    expect(productionBuild).toContain('npx cdk synth');
    expect(productionBuild).toContain("'cdk.out.prod/**/*'");

    expect(productionDeploy).toContain('--app cdk.out.prod');
    expect(productionDeploy).toContain('OneHook-Certificate-prod');
    expect(productionDeploy).toContain('OneHook-Frontend-prod');
    expect(productionDeploy).not.toContain('npm run build');
    expect(productionDeploy).not.toContain('npm test');
    expect(productionDeploy).not.toContain('cdk synth');
  });

  it('packages and deploys Mr.OneHook with the main site and checks both hosts', () => {
    expect(productionBuild).toContain('test -s dist-infra/mr-onehook/index.html');
    expect(productionBuild).toContain('test -s dist-infra/mr-onehook/pricing/index.html');
    expect(productionBuild).toContain('infra/stacks/mr-intro-app.ts');
    expect(productionBuild).toContain("'cdk.out.mr/**/*'");
    expect(productionBuild).not.toContain('aws cloudformation');
    for (const spec of [productionBuild, productionDeploy]) {
      expect(spec).toContain('test -s cdk.out.mr/OneHook-MrIntro-prod.template.json');
    }
    expect(productionDeploy).toContain("['OneHook-Certificate-prod'].CertificateArn");
    expect(productionDeploy).toContain('cdk deploy OneHook-MrIntro-prod');
    expect(productionDeploy).toContain('--app cdk.out.mr');
    expect(productionDeploy).toContain('--parameters "CertificateArn=$cert"');
    expect(smoke).toContain('"${SITE_URL}/"');
    expect(smoke).toContain('&& node scripts/smoke-mr-onehook.mjs');
  });

  it('has no GitHub Actions deployment workflow', () => {
    expect(existsSync(new URL('.github/workflows/deploy-frontend.yml', root))).toBe(false);
    expect(existsSync(new URL('.github/workflows/ci.yml', root))).toBe(true);
  });
});
