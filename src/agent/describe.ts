// Plain statements built straight from tool data, for when the model's own answer cannot be shown.
// Free text from records (deploy summaries, runbook bodies, notes) is deliberately left out.
type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function describeItem(item: Data): string {
  if (item.metric && item.summary) {
    return `${item.service} ${item.metric}, ${item.from} to ${item.to}: min ${item.summary.min}, max ${item.summary.max} at ${item.summary.max_at}`;
  }
  if (Array.isArray(item.deploys)) {
    const list = item.deploys.map((d: Data) => describeItem(d)).join('; ');
    return item.total_matching === 0
      ? 'no deploys in the range searched'
      : `${item.total_matching} deploys: ${list}`;
  }
  if (Array.isArray(item.sections)) {
    return `runbook sections: ${item.sections.map((s: Data) => s.item_id).join(', ') || 'none found'}`;
  }
  if (item.version && item.deployed_at) {
    return `${item.item_id}: ${item.service} ${item.version} (${item.kind}) at ${item.deployed_at}`;
  }
  if (item.title && item.severity) return `${item.item_id}: ${item.title} (${item.severity}, ${item.status})`;
  if (item.status === 'pending_approval')
    return `${item.action_type} is waiting for approval (${item.item_id})`;
  if (item.heading) return `runbook section ${item.item_id}: ${item.heading}`;
  return String(item.item_id ?? '');
}
