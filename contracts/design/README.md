# On-premises webhooks and AI workflows

This engineering pack accompanies the 21-page system design. It contains a proposed interface, a small reference interpreter for offline examples, and a delivery plan. It does not install a service. All example hosts are reserved names, and the event data is synthetic.

## Reading order

| File | Use |
| --- | --- |
| [Editable design](webhook-system-design.md) | Review architecture, service behavior, security, sizing, implementation phases and release gates. The three diagrams use Mermaid. |
| [Backlog](planning/backlog.csv) | Sort by phase and week. Dependencies are space-separated task IDs. OwnerRole names the team role responsible. DesignPages points to the PDF. |
| [On-premises profile](deployment/site-profile.example.yaml) | Agree on network paths, caps, retention, AI limits and delivery settings before creating actual deployment manifests. |
| [Implementation notes](deployment/implementation-notes.md) | Define service responsibilities, the end-to-end API flow, safe model prompts, configuration promotion and failure drills. |
| [OpenAPI](api/openapi.yaml) | Review the 29 proposed operations on three separate virtual hosts. Keep server overrides when importing the specification. |
| [Workflow model](workflows/workflow.schema.json) | Use JSON Schema Draft 2020-12 for structure. Enforce operation order, field flow and authorization separately. |
| [Example with AI](workflows/triage.json) and [rules only](workflows/rules-only.json) | Compare the two draft plans. No version ID, credential or approval is supplied by either plan. |
| [Event](workflows/event.json) and [cases](tests/cases.json) | Inspect inputs, expected step decisions and planned notices. All model results are mocks. |

## Run the offline checks

Use Python 3.10 or later in an environment with jsonschema 4.18 or later and PyYAML 6 installed from an approved package mirror. From the extracted folder run the following command.

```sh
python3 tests/check.py
```

The checker makes no network calls. It validates four schemas, compiles the two examples, runs eleven decision cases, rejects twelve invalid plans, checks selected OpenAPI invariants and verifies backlog dependencies and configuration consistency. It is a reference for engineering tests and does not execute production actions. The program does not exercise real model quality, signature verification, storage, isolation, load or disaster recovery.

## Important boundaries

- The synthetic pilot keeps all three hostnames private. A future partner-facing proxy may expose only the signed POST operation. Never infer a network policy from an OpenAPI document alone.
- The example delivery connector is disabled. It requires an approved address set, credential alias, TLS identity and isolated test receiver. Simulations can render its proposed projection with all egress disabled. Actual delivery must fail closed until the connector is enabled and approved.
- No real event, invoice, loan file, customer identifier, private host, credential, key material or production URL belongs in fixtures, model instructions, logs or issue comments.
- The sample operations cover a narrow build-event use case. Register each additional schema, allowed data projection and destination template through a reviewed release.
