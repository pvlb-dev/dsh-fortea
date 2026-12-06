import { wrap, pickQuery, asNumber } from './common.js'

const RELEASE_TOOLS = new Set([
  'fortea_releases',
  'fortea_release_plan',
  'fortea_release_assistant',
  'fortea_ci',
  'fortea_ci_logs_analyze',
  'fortea_task_tracker_sync',
  'fortea_memory_brain_sync',
  'fortea_incident_report',
  'fortea_packages_list',
  'fortea_package_get',
  'fortea_package_delete',
  'fortea_package_config',
])

export function isReleaseTool(name) {
  return RELEASE_TOOLS.has(name)
}

export async function handleReleaseTool(name, args, deps, ctx) {
  const { client, settings, remoteUrl, owner, repo } = ctx

  if (name === 'fortea_release_assistant') {
    const { runReleaseAssistant } = await import('../release-assistant.js')
    return runReleaseAssistant(args, deps)
  }

  if (name === 'fortea_memory_brain_sync') {
    const { runMemoryBrainSync } = await import('../memory-brain-sync.js')
    return runMemoryBrainSync(args, deps)
  }

  if (name === 'fortea_ci_logs_analyze') {
    const { runCiLogsAnalyze } = await import('../ci-explainer.js')
    return runCiLogsAnalyze(args, { ...deps, client, settings, remoteUrl })
  }

  if (name === 'fortea_task_tracker_sync') {
    const { runTaskTrackerSync } = await import('../task-tracker-sync.js')
    return runTaskTrackerSync(args, { ...deps, client, settings, remoteUrl })
  }

  if (name === 'fortea_incident_report') {
    const { runIncidentReport } = await import('../incident-report.js')
    return runIncidentReport(args, { ...deps, client, settings, remoteUrl })
  }

  if (name === 'fortea_release_plan') {
    const { buildReleasePlan } = await import('../release-generator.js')
    return buildReleasePlan({ ...args, owner: args.owner || owner, repo: args.repo || repo }, { ...deps, client, settings })
  }

  if (name === 'fortea_packages_list') {
    const { listRegistryPackages } = await import('../package-registry.js')
    return listRegistryPackages({ ...args, owner: args.owner || owner, repo: args.repo || repo }, { ...deps, client, settings })
  }

  if (name === 'fortea_package_get') {
    const { getRegistryPackage } = await import('../package-registry.js')
    return getRegistryPackage({ ...args, owner: args.owner || owner }, { ...deps, client, settings })
  }

  if (name === 'fortea_package_delete') {
    const { deleteRegistryPackageVersion } = await import('../package-registry.js')
    return deleteRegistryPackageVersion({ ...args, owner: args.owner || owner }, { ...deps, client, settings })
  }

  if (name === 'fortea_package_config') {
    const { generateRegistryConfig } = await import('../package-registry.js')
    return generateRegistryConfig({ ...args, owner: args.owner || owner }, { ...deps, client, settings })
  }

  switch (name) {
    case 'fortea_releases': {
      const action = args.action || 'list'
      if (action === 'list') {
        return wrap(await client.listReleases(owner, repo, pickQuery(args, ['limit', 'page'])))
      }
      if (action === 'create') {
        return wrap(await client.createRelease(owner, repo, {
          tag_name: args.tag_name,
          name: args.name,
          body: args.body,
        }))
      }
      if (action === 'update') {
        return wrap(await client.updateRelease(owner, repo, asNumber(args.release_id), { name: args.name, body: args.body }))
      }
      if (action === 'delete') {
        if (args.confirm !== true) {
          return { ok: false, error: 'Deleting a release requires confirm: true (boolean).' }
        }
        return wrap(await client.deleteRelease(owner, repo, asNumber(args.release_id)))
      }
      if (action === 'plan') {
        const { planReleaseNow } = await import('../release-now.js')
        return planReleaseNow({ owner, repo }, deps)
      }
      if (action === 'notes') {
        const { buildReleaseNotes } = await import('../release-notes.js')
        return buildReleaseNotes({ owner, repo, fromTag: args.fromTag, toTag: args.toTag }, { client })
      }
      return { ok: false, error: `unknown action: ${action}` }
    }

    case 'fortea_ci': {
      const action = args.action || 'status'
      if (action === 'status') {
        return wrap(await client.listActionsRuns(owner, repo, pickQuery(args, ['branch', 'sha', 'limit', 'page'])))
      }
      if (action === 'jobs') {
        return wrap(await client.listRunJobs(owner, repo, asNumber(args.run_id), {}))
      }
      if (action === 'run') {
        return wrap(await client.getActionsRun(owner, repo, asNumber(args.run_id)))
      }
      if (action === 'logs') {
        return wrap(await client.getJobLogs(owner, repo, asNumber(args.job_id)))
      }
      if (action === 'rerun') {
        if (args.confirm !== true) return { ok: false, error: 'Rerunning a job requires confirm: true (boolean).' }
        if (!args.job_id && !args.run_id) return { ok: false, error: 'Rerunning requires job_id or run_id.' }
        if (args.job_id) {
          if (args.run_id) {
            return wrap(await client.rerunActionsJob(owner, repo, asNumber(args.run_id), asNumber(args.job_id)))
          }
          return wrap(await client.rerunActionsJob(owner, repo, asNumber(args.job_id)))
        }
        return wrap(await client.rerunActionsRun(owner, repo, asNumber(args.run_id)))
      }
      if (action === 'dispatch') {
        // #98: a session asked for `workflow_dispatch`, was misrouted to
        // issue_flow, and fell back to the raw API because this was missing.
        if (args.confirm !== true) return { ok: false, error: 'Dispatching a workflow requires confirm: true (boolean).' }
        const workflowId = args.workflow_id || args.workflow
        if (!workflowId) return { ok: false, error: 'Dispatching requires workflow_id (the workflow file name, e.g. ci.yml, or its id).' }
        if (!args.ref) return { ok: false, error: 'Dispatching requires ref (the branch or tag the workflow runs on).' }
        const dispatched = await client.dispatchWorkflow(owner, repo, String(workflowId), {
          ref: String(args.ref),
          inputs: args.inputs,
        })
        if (!dispatched?.ok) return wrap(dispatched)
        return { ok: true, data: { dispatched: true, workflow_id: String(workflowId), ref: String(args.ref) } }
      }
      if (action === 'explain') {
        const { explainFailedJob } = await import('../ci-explainer.js')
        return { ok: true, data: explainFailedJob(args.job || {}) }
      }
      return { ok: false, error: `unknown action: ${action}` }
    }

    default:
      return { ok: false, error: `Unknown release tool: ${name}` }
  }
}
