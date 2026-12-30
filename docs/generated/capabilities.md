# Memphis capabilities

Generated from the tool manifest and provider dispatchers. Availability still depends on runtime policy, optional integrations and local permissions.

## Provider diagnostics

The CLI uses memphis providers with --provider. The TUI uses /providers followed by the operation and provider.

| CLI and TUI operation | HTTP route                          | MCP                        | Evidence                             |
| --------------------- | ----------------------------------- | -------------------------- | ------------------------------------ |
| inspect               | GET /v1/providers/inspect           | memphis_credential_inspect | configuration                        |
| credential-check      | POST /v1/providers/credential-probe | memphis_credential_probe   | local decryption                     |
| probe                 | POST /v1/providers/probe            | memphis_provider_probe     | remote generation, may incur charges |

## Registered tools

| Name                           | Tier | Effect   | Native      | MCP         | In-process  |
| ------------------------------ | ---- | -------- | ----------- | ----------- | ----------- |
| memphis_brave_search           | 2    | network  | available   | available   | available   |
| memphis_build                  | 2    | process  | unsupported | available   | available   |
| memphis_case_append            | 0    | mutation | available   | available   | available   |
| memphis_case_query             | 0    | read     | available   | available   | available   |
| memphis_chain_query            | 0    | read     | optional    | optional    | optional    |
| memphis_chain_verify           | 0    | read     | available   | available   | available   |
| memphis_classify               | 2    | network  | available   | available   | available   |
| memphis_code_read              | 2    | read     | available   | available   | available   |
| memphis_cognitive_mode_set     | 2    | mutation | unsupported | available   | available   |
| memphis_config_reload          | 2    | mutation | unsupported | available   | available   |
| memphis_config_set             | 2    | mutation | unsupported | available   | available   |
| memphis_config_show            | 0    | read     | unsupported | available   | available   |
| memphis_credential_inspect     | 0    | read     | unsupported | available   | available   |
| memphis_credential_probe       | 1    | read     | unsupported | available   | available   |
| memphis_cron                   | 2    | process  | unsupported | available   | available   |
| memphis_cron_script            | 2    | process  | available   | unsupported | unsupported |
| memphis_db                     | 2    | mutation | unsupported | available   | available   |
| memphis_decide                 | 0    | mutation | available   | available   | available   |
| memphis_deploy                 | 2    | process  | unsupported | available   | available   |
| memphis_exec                   | 2    | process  | available   | available   | available   |
| memphis_exec_analyze           | 1    | read     | unsupported | available   | available   |
| memphis_fs_ops                 | 2    | mutation | unsupported | available   | available   |
| memphis_fs_write               | 2    | mutation | unsupported | available   | available   |
| memphis_git                    | 2    | mutation | available   | available   | available   |
| memphis_glob                   | 2    | read     | available   | available   | available   |
| memphis_grep                   | 2    | read     | available   | available   | available   |
| memphis_health                 | 0    | read     | available   | available   | available   |
| memphis_health_check           | 1    | network  | unsupported | available   | available   |
| memphis_journal                | 0    | mutation | available   | available   | available   |
| memphis_kartograf              | 1    | read     | unsupported | available   | available   |
| memphis_loop_step              | 0    | read     | unsupported | available   | available   |
| memphis_lr_dashboard           | 0    | mutation | unsupported | available   | available   |
| memphis_media_ingest           | 2    | mutation | unsupported | available   | available   |
| memphis_minimax_h3             | 2    | mutation | unsupported | available   | available   |
| memphis_package                | 2    | process  | unsupported | available   | available   |
| memphis_presence               | 0    | read     | unsupported | available   | available   |
| memphis_provider_probe         | 2    | network  | unsupported | available   | available   |
| memphis_providers              | 0    | read     | unsupported | optional    | optional    |
| memphis_recall                 | 0    | read     | available   | available   | available   |
| memphis_repair                 | 0    | mutation | unsupported | available   | available   |
| memphis_restart                | 2    | mutation | unsupported | available   | available   |
| memphis_search                 | 0    | read     | available   | available   | available   |
| memphis_self_deploy_verify     | 0    | process  | unsupported | available   | available   |
| memphis_self_describe          | 0    | read     | unsupported | available   | available   |
| memphis_self_governance_status | 0    | read     | unsupported | available   | available   |
| memphis_self_modify            | 2    | process  | available   | available   | available   |
| memphis_self_plan_advance      | 0    | mutation | unsupported | available   | available   |
| memphis_self_plan_cancel       | 0    | mutation | unsupported | available   | available   |
| memphis_self_plan_create       | 0    | mutation | unsupported | available   | available   |
| memphis_self_plan_get          | 0    | read     | unsupported | available   | available   |
| memphis_self_pr_open           | 2    | process  | unsupported | available   | available   |
| memphis_self_review            | 0    | read     | unsupported | available   | available   |
| memphis_skill_create           | 2    | mutation | unsupported | available   | available   |
| memphis_skill_install          | 2    | mutation | unsupported | available   | available   |
| memphis_skill_list             | 1    | read     | unsupported | available   | available   |
| memphis_skill_show             | 1    | read     | unsupported | available   | available   |
| memphis_skill_validate         | 1    | read     | unsupported | available   | available   |
| memphis_slo_status             | 0    | read     | unsupported | available   | available   |
| memphis_soul_read              | 0    | read     | available   | available   | available   |
| memphis_soul_write             | 0    | mutation | available   | available   | available   |
| memphis_system_info            | 0    | read     | unsupported | optional    | optional    |
| memphis_tensor_status          | 0    | read     | unsupported | available   | available   |
| memphis_test                   | 2    | process  | available   | available   | available   |
| memphis_vault_list             | 0    | read     | available   | unsupported | unsupported |
| memphis_wallet_sign            | 2    | process  | unsupported | available   | available   |
| memphis_web_fetch              | 2    | network  | available   | available   | available   |
| memphis_web_search             | 2    | network  | unsupported | available   | available   |
