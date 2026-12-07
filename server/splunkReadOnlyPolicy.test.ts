import assert from 'node:assert/strict'
import test from 'node:test'
import { ALLOWED_SPLUNK_MCP_TOOLS, isAllowedSplunkMcpTool, validateReadOnlySpl } from './splunkReadOnlyPolicy.js'

test('only the six required Splunk core read tools are allowed', () => {
  assert.deepEqual(ALLOWED_SPLUNK_MCP_TOOLS, [
    'splunk_run_query', 'splunk_get_indexes', 'splunk_get_index_info',
    'splunk_get_info', 'splunk_get_metadata', 'splunk_get_user_info',
  ])
  assert.equal(isAllowedSplunkMcpTool('splunk_run_query'), true)
  for (const tool of ['splunk_run_saved_search', 'splunk_get_user_list', 'splunk_create_index', 'saia_generate_spl', 'o11y_execute_signalflow_program']) {
    assert.equal(isAllowedSplunkMcpTool(tool), false)
  }
})

test('read-only SPL1 pipelines and validated subsearches are accepted', () => {
  for (const spl of [
    'index=example | stats count',
    'search index="example" status>=500 | timechart span=1h count',
    'index=example message="| delete is text" | fields _time, message | head 10',
    'index=example [ search index=example action=failure | stats count by user | return 20 user ] | stats count',
    '| tstats count where index=example by sourcetype',
  ]) assert.equal(validateReadOnlySpl(spl, ['example']).valid, true, spl)
})

test('write, unknown, obfuscated, cross-index, and malformed SPL are rejected structurally', () => {
  for (const spl of [
    'index=example | delete',
    'index=example | collect index=summary',
    'index=example | outputlookup findings.csv',
    'index=example | sendemail to="x@example.test"',
    'index=example | map search="search index=example"',
    'index=example | rest /services/data/indexes',
    'index=example | made_up_command value=1',
    'inputlookup findings.csv index=example | stats count',
    'savedsearch existing_search index=example | stats count',
    'loadjob saved_search_id index=example | stats count',
    'makeresults index=example | stats count',
    'delete index=example',
    'index=example [ search index=example | delete ] | stats count',
    '`unsafe_macro` index=example | stats count',
    'index=example; | stats count',
    '@spl2 from index:example | stats count()',
    'index=* | stats count',
    'index=other | stats count',
    'index=example | eval x="unterminated',
  ]) assert.equal(validateReadOnlySpl(spl, ['example']).valid, false, spl)
})
