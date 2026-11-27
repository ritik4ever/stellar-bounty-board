# Operational Runbook

This runbook provides step-by-step procedures for common operational tasks in production. Use these procedures when you need to perform maintenance, recover from errors, or manage the bounty system.

## Table of Contents

- [Reset Bounty Store](#reset-bounty-store)
- [Rotate Maintainer Public Key](#rotate-maintainer-public-key)
- [Force-Expire a Reservation](#force-expire-a-reservation)
- [Recover from Corrupt JSON](#recover-from-corrupt-json)
- [Emergency Contract Pause](#emergency-contract-pause)
- [Redeploy Contract](#redeploy-contract)
- [Incident Response: Compromised Arbiter Key](#incident-response-compromised-arbiter-key)
- [Reseed Local Test Data Deterministically](#reseed-local-test-data-deterministically)
- [Recover from Testnet/Mainnet Network Mismatch](#recover-from-testnetmainnet-network-mismatch)
- [Update OpenAPI Snapshot](#update-openapi-snapshot)

---

## Reset Bounty Store

**Use case:** Clear all bounty data during development, testing, or after a data migration error. This is a destructive operation.

### Prerequisites

- Access to the backend server (SSH or console)
- Write permissions to the data directory
- Backup of current bounty data (recommended)

### Steps

1. **Stop the backend service**

   ```bash
   # If using systemd
   sudo systemctl stop stellar-bounty-board-backend

   # If using Docker
   docker-compose down

   # If using Railway/Render: use the dashboard to stop the service
   ```

2. **Backup existing data**

   ```bash
   # Navigate to the backend directory
   cd /path/to/backend

   # Create backup directory
   mkdir -p backups/$(date +%Y%m%d_%H%M%S)

   # Copy bounty store and audit log
   cp data/bounties.json backups/$(date +%Y%m%d_%H%M%S)/
   cp data/bounties.audit.json backups/$(date +%Y%m%d_%H%M%S)/ 2>/dev/null || true
   ```

3. **Reset the bounty store**

   ```bash
   # Option 1: Delete the files (will be recreated with sample data on restart)
   rm data/bounties.json
   rm data/bounties.audit.json

   # Option 2: Replace with empty array
   echo "[]" > data/bounties.json
   echo "[]" > data/bounties.audit.json
   ```

4. **Restart the backend service**

   ```bash
   # If using systemd
   sudo systemctl start stellar-bounty-board-backend

   # If using Docker
   docker-compose up -d

   # If using Railway/Render: use the dashboard to restart the service
   ```

5. **Verify the reset**
   ```bash
   # Check the API health endpoint
   curl https://your-backend.example.com/api/health

   # Verify empty bounty list
   curl https://your-backend.example.com/api/bounties
   ```

### Expected Output

- Health check returns `{ "status": "ok", ... }`
- `/api/bounties` returns an envelope whose `data` array is empty — `{ "data": [], "total": 0, ... }`, not a bare `[]`
- No errors in backend logs

### Worked Example (local development)

A complete run against a local backend, seeded with two bounties so the reset is visible. Everything below is copy-pasteable and the output is from an actual run, not an illustration.

**1. Seed the store so there is something to clear**

```bash
$ cat > backend/data/bounties.json <<'JSON'
[
  { "id": "demo-1", "issueNumber": 101, "title": "Demo bounty one", "reward": "100", "status": "open" },
  { "id": "demo-2", "issueNumber": 102, "title": "Demo bounty two", "reward": "250", "status": "open" }
]
JSON
$ node -e "console.log(require('./backend/data/bounties.json').length)"
2
```

**2. Start the backend and look at the API before the reset**

```bash
$ npx tsx src/index.ts
[2026-09-24 13:57:09.929 +0000] INFO: server_listen

$ curl -s http://localhost:3001/api/health
{"service":"stellar-bounty-board-api","status":"ok","timestamp":"2026-09-24T13:57:10.721Z"}

$ curl -s http://localhost:3001/api/bounties
{"data":[{"id":"demo-1","issueNumber":101,"title":"Demo bounty one","reward":"100","status":"open",...},{"id":"demo-2",...}],"total":2,"page":1,"pageSize":20,"hasMore":false}
```

Note the shape: the payload is an envelope, so a script that counts top-level keys returns 5, not the number of bounties. Read `data` — or `total`.

**3. Back up**

```bash
$ mkdir -p backups/20260924_135708
$ cp data/bounties.json backups/20260924_135708/
$ cp data/bounties.audit.json backups/20260924_135708/
$ ls -1 backups/20260924_135708/
bounties.audit.json
bounties.json
```

**4. Stop the service — and confirm it actually stopped**

This is the step that bites. Stopping by PID a process started through `npx` kills the wrapper and leaves the server running, and the reset then looks like it did nothing because you are still talking to the old process.

```bash
$ kill 151358
$ curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3001/api/health
200          # still serving — the wrapper died, the server did not
$ pkill -f "tsx src/index.ts"
$ pgrep -fc "tsx src/index.ts"
0
$ curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3001/api/health
000          # nothing is listening now
```

Do not continue to the reset until the health check fails.

**5. Reset the store**

```bash
$ echo "[]" > data/bounties.json
$ echo "[]" > data/bounties.audit.json
$ cat data/bounties.json
[]
```

**6. Restart and verify**

```bash
$ npx tsx src/index.ts
[2026-09-24 13:57:39.xxx +0000] INFO: server_listen

$ curl -s http://localhost:3001/api/health
{"service":"stellar-bounty-board-api","status":"ok","timestamp":"2026-09-24T13:57:39.660Z"}

$ curl -s http://localhost:3001/api/bounties
{"data":[],"total":0,"page":1,"pageSize":20,"hasMore":false}
```

Empty `data` and `total: 0` is what the reset looks like. If entries are still there, step 4 did not take effect — check for a process still holding port 3001 before looking anywhere else.

**7. Restore from the backup (the Rollback path, exercised)**

```bash
$ cp backups/20260924_135708/bounties.json data/
$ cp backups/20260924_135708/bounties.audit.json data/
$ curl -s http://localhost:3001/api/bounties | python3 -c 'import json,sys;print(json.load(sys.stdin)["total"])'
2
```

### Rollback

If you need to restore the previous data:

```bash
# Stop the service
sudo systemctl stop stellar-bounty-board-backend

# Restore from backup
cp backups/20240529_120000/bounties.json data/
cp backups/20240529_120000/bounties.audit.json data/

# Restart the service
sudo systemctl start stellar-bounty-board-backend
```

---

## Rotate Maintainer Public Key

**Use case:** A maintainer's Stellar public key has been compromised or needs to be changed for security reasons.

### Prerequisites

- Access to the backend server
- The new Stellar public key for the maintainer
- List of bounty IDs that need to be updated
- Backup of current bounty data

### Steps

1. **Backup current data**

   ```bash
   cd /path/to/backend
   mkdir -p backups/$(date +%Y%m%d_%H%M%S)
   cp data/bounties.json backups/$(date +%Y%m%d_%H%M%S)/
   cp data/bounties.audit.json backups/$(date +%Y%m%d_%H%M%S)/
   ```

2. **Stop the backend service**

   ```bash
   sudo systemctl stop stellar-bounty-board-backend
   ```

3. **Identify bounties to update**

   ```bash
   # Find all bounties with the old maintainer key
   OLD_KEY="GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
   grep -n "\"maintainer\": \"$OLD_KEY\"" data/bounties.json
   ```

4. **Update the maintainer key**

   ```bash
   # Use sed to replace the old key with the new key
   OLD_KEY="GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
   NEW_KEY="GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

   sed -i "s/$OLD_KEY/$NEW_KEY/g" data/bounties.json
   ```

5. **Validate the JSON**

   ```bash
   # Ensure the file is still valid JSON
   python3 -m json.tool data/bounties.json > /dev/null
   echo "JSON is valid"
   ```

6. **Restart the backend service**

   ```bash
   sudo systemctl start stellar-bounty-board-backend
   ```

7. **Verify the update**
   ```bash
   # Check that bounties now show the new maintainer key
   curl https://your-backend.example.com/api/bounties | grep "$NEW_KEY"
   ```

### Expected Output

- JSON validation passes without errors
- API returns bounties with the new maintainer key
- No errors in backend logs
- Audit log shows the key change (if you manually add an audit entry)

### Important Notes

- This updates the maintainer key in the JSON store only. If the Soroban contract is deployed, you may need to update on-chain data as well.
- Consider adding an audit log entry for this change:
  ```bash
  # Manually add an audit entry (optional but recommended)
  AUDIT_ENTRY='{
    "id": "AUD-999999",
    "bountyId": "BNT-0001",
    "fromStatus": "open",
    "toStatus": "open",
    "transition": "maintainer_key_rotation",
    "actor": "admin",
    "timestamp": '$(date +%s)',
    "metadata": {
      "oldKey": "'$OLD_KEY'",
      "newKey": "'$NEW_KEY'"
    }
  }'

  # Append to audit log
  echo "$AUDIT_ENTRY" >> data/bounties.audit.json
  ```

---

## Force-Expire a Reservation

**Use case:** A contributor has reserved a bounty but is unresponsive, and you need to release it back to the pool before the reservation timeout expires.

### Prerequisites

- Access to the backend server
- The bounty ID to force-expire
- Backup of current bounty data

### Steps

1. **Backup current data**

   ```bash
   cd /path/to/backend
   mkdir -p backups/$(date +%Y%m%d_%H%M%S)
   cp data/bounties.json backups/$(date +%Y%m%d_%H%M%S)/
   cp data/bounties.audit.json backups/$(date +%Y%m%d_%H%M%S)/
   ```

2. **Stop the backend service**

   ```bash
   sudo systemctl stop stellar-bounty-board-backend
   ```

3. **Locate the bounty in the JSON file**

   ```bash
   # Find the bounty by ID
   BOUNTY_ID="BNT-0001"
   grep -A 20 "\"id\": \"$BOUNTY_ID\"" data/bounties.json
   ```

4. **Update the bounty status**
   ```bash
   # Use a script to update the bounty (Python example)
   python3 << 'EOF'
   ```

import json
import sys

bounty_id = "BNT-0001"
file_path = "data/bounties.json"

with open(file_path, 'r') as f:
bounties = json.load(f)

for bounty in bounties:
if bounty['id'] == bounty_id:
bounty['status'] = 'open'
bounty['contributor'] = None
bounty['reservedAt'] = None
bounty['version'] = bounty.get('version', 0) + 1
bounty['events'].append({
'type': 'expired',
'timestamp': int(**import**('time').time()),
'details': {'reason': 'admin_force_expire'}
})
print(f"Updated bounty {bounty_id}")
break

with open(file_path, 'w') as f:
json.dump(bounties, f, indent=2)

print("Done")
EOF

````

5. **Add audit log entry**
```bash
python3 << 'EOF'
import json
import time

audit_entry = {
 "id": "AUD-" + str(int(time.time())),
 "bountyId": "BNT-0001",
 "fromStatus": "reserved",
 "toStatus": "open",
 "transition": "expire",
 "actor": "admin",
 "timestamp": int(time.time()),
 "metadata": {
     "reason": "admin_force_expire",
     "manual_intervention": True
 }
}

audit_file = "data/bounties.audit.json"
with open(audit_file, 'r') as f:
 audits = json.load(f)

audits.append(audit_entry)

with open(audit_file, 'w') as f:
 json.dump(audits, f, indent=2)

print("Audit log updated")
EOF
````

6. **Validate the JSON**

   ```bash
   python3 -m json.tool data/bounties.json > /dev/null
   python3 -m json.tool data/bounties.audit.json > /dev/null
   echo "JSON is valid"
   ```

7. **Restart the backend service**

   ```bash
   sudo systemctl start stellar-bounty-board-backend
   ```

8. **Verify the update**
   ```bash
   # Check the bounty status via API
   curl https://your-backend.example.com/api/bounties | grep "BNT-0001"
   ```

### Expected Output

- JSON validation passes
- Bounty status changes from `reserved` to `open`
- Contributor field is cleared
- Audit log shows the force-expire action
- API returns the updated bounty

### Alternative: API-Based Approach

If you have admin access to the API, you can use the refund endpoint instead:

```bash
# Refund the bounty (only works for open or reserved bounties)
curl -X POST https://your-backend.example.com/api/bounties/BNT-0001/refund \
  -H "Content-Type: application/json" \
  -d '{
    "maintainer": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
  }'
```

Then recreate the bounty with the same details.

---

## Recover from Corrupt JSON

**Use case:** The bounty store or audit log file has become corrupted (invalid JSON) and the backend is failing to start.

### Prerequisites

- Access to the backend server
- Backup of the corrupted file
- Text editor or JSON repair tool

### Steps

1. **Identify the corruption**

   ```bash
   # Try to validate the JSON
   python3 -m json.tool data/bounties.json
   # Note the error message and line number
   ```

2. **Backup the corrupted file**

   ```bash
   cp data/bounties.json data/bounties.json.corrupted.$(date +%Y%m%d_%H%M%S)
   cp data/bounties.audit.json data/bounties.audit.json.corrupted.$(date +%Y%m%d_%H%M%S) 2>/dev/null || true
   ```

3. **Attempt to repair the JSON**

   **Option A: Use jq (if available)**

   ```bash
   # Try to parse and reformat (may fix simple issues)
   jq '.' data/bounties.json > data/bounties.json.repaired 2>&1

   # If successful, replace the original
   if [ $? -eq 0 ]; then
     mv data/bounties.json.repaired data/bounties.json
     echo "JSON repaired successfully"
   fi
   ```

   **Option B: Manual repair with text editor**

   ```bash
   # Open the file in a text editor
   nano data/bounties.json
   # or
   vim data/bounties.json

   # Look for common issues:
   # - Missing commas between array elements
   # - Trailing commas
   # - Unclosed brackets or braces
   # - Invalid escape sequences
   ```

   **Option C: Extract valid data and rebuild**

   ```bash
   # If the file is severely corrupted, extract what you can
   python3 << 'EOF'
   ```

import json
import re

file_path = "data/bounties.json"

try: # Try to read as much as possible
with open(file_path, 'r') as f:
content = f.read()

    # Find all JSON objects (bounty records)
    pattern = r'\{[^{}]*"id"[^{}]*\}'
    matches = re.findall(pattern, content, re.DOTALL)

    valid_bounties = []
    for match in matches:
        try:
            bounty = json.loads(match)
            if 'id' in bounty:
                valid_bounties.append(bounty)
        except:
            continue

    # Write the recovered data
    with open(file_path, 'w') as f:
        json.dump(valid_bounties, f, indent=2)

    print(f"Recovered {len(valid_bounties)} bounty records")

except Exception as e:
print(f"Error: {e}")
EOF

````

4. **Validate the repaired file**
```bash
python3 -m json.tool data/bounties.json > /dev/null
if [ $? -eq 0 ]; then
  echo "JSON is now valid"
else
  echo "JSON still invalid, manual repair needed"
fi
````

5. **Handle the audit log (if corrupted)**

   ```bash
   # The audit log can be safely reset to an empty array if needed
   echo "[]" > data/bounties.audit.json
   echo "Audit log reset to empty array"
   ```

6. **Restart the backend service**

   ```bash
   sudo systemctl start stellar-bounty-board-backend
   ```

7. **Verify the system is working**
   ```bash
   # Check health endpoint
   curl https://your-backend.example.com/api/health

   # Check bounty list
   curl https://your-backend.example.com/api/bounties
   ```

### Expected Output

- JSON validation passes
- Backend service starts successfully
- API returns bounty data (may be reduced if data was lost)
- No errors in logs

### Data Recovery Notes

- If data was lost during recovery, check the corrupted backup file for recoverable fragments
- Consider reaching out to maintainers to recreate lost bounties if necessary
- Audit log can be rebuilt from bounty event history if needed

---

## Emergency Contract Pause

**Use case:** A critical vulnerability, exploit, or severe anomaly is detected in the Soroban smart contract, requiring an immediate halt of all contract interactions to prevent fund loss.

### Prerequisites

- Access to the Soroban CLI
- The admin secret key for the deployed contract (only the contract admin holds this authority)
- The deployed contract ID
- Access to project communication channels to notify maintainers and contributors

### 1. Invoke the Pause Function

Only the address holding admin authority for the contract can invoke the `pause()` function.

```bash
# Invoke the circuit breaker to pause the contract
soroban contract invoke \
  --id $SOROBAN_CONTRACT_ID \
  --source YOUR_ADMIN_SECRET_KEY \
  --network $SOROBAN_NETWORK_URL \
  -- \
  pause
```

Verify the contract is paused by attempting a non-state-changing read or by checking the pause status if a getter is available:

```bash
soroban contract invoke \
  --id $SOROBAN_CONTRACT_ID \
  --source YOUR_ADMIN_SECRET_KEY \
  --network $SOROBAN_NETWORK_URL \
  -- \
  is_paused
```

### 2. Post-Pause Triage

Once the contract is paused, immediately begin triage:

1. **Assess Affected Bounties:** Query the contract or backend database to identify bounties that were in an active, funded, or payout state at the time of the exploit.
2. **Review On-Chain Data:** Check recent transactions to the contract to isolate the exploit vector and determine if funds were already compromised.
3. **Notify Users:** Communicate the incident to the community immediately to prevent confusion.

### 3. Incident Communication Template

Use the following template to communicate the incident in the project's Discord/Slack and GitHub discussions:

> **[URGENT] Stellar Bounty Board Contract Paused**
>
> **Status:** The smart contract has been temporarily paused by administrators.
> **Reason:** We are investigating a potential security anomaly/vulnerability.
> **Impact:** All bounty creations, claims, and payouts are currently halted. Existing funds are secured (or state current status of funds).
> **Next Steps:** Our team is actively investigating the issue and working on a remediation. We will provide another update within [Timeframe, e.g., 2 hours].
>
> Please do not attempt to interact with the contract until further notice. Thank you for your patience.

### 4. Remediation and Unpause Criteria

Do **NOT** unpause the contract until all of the following criteria are strictly met:

1. **Vulnerability Identified:** The root cause of the exploit or anomaly has been definitively identified.
2. **Patch Developed and Audited:** A fix has been developed, tested on testnet, and reviewed by at least two core maintainers (and ideally a security auditor).
3. **Contract Upgraded/Migrated:** The patched contract has been deployed (either via contract upgrade if supported, or via a state migration to a new contract ID).
4. **State Verification:** All bounty states and balances have been verified as correct or restored from a known good snapshot.
5. **Admin Consensus:** A formal sign-off from the core maintainer team is required to resume operations.

Once approved, the admin can invoke the `unpause()` function (or deploy the new contract) to resume normal operations.

```bash
soroban contract invoke \
  --id $SOROBAN_CONTRACT_ID \
  --source YOUR_ADMIN_SECRET_KEY \
  --network $SOROBAN_NETWORK_URL \
  -- \
  unpause
```

---

## Redeploy Contract

**Use case:** Deploy a new version of the Soroban smart contract, rotate the arbiter key, or redeploy following critical contract bugs/failed deployments.

### Triggers for Redeployment

Unlike backend or frontend services, the Soroban smart contract layer cannot be hotfixed on-chain without an explicit upgrade mechanism. A contract redeployment is required when:
- **Arbiter Rotation Required:** When the arbiter key is compromised, decommissioned, or rotated, because the arbiter address is set at initialization time (`initialize`) and cannot be updated in-place without redeploying.
- **Contract Bug / Security Vulnerability:** Discovery of an unpatchable flaw or exploit in the deployed smart contract WASM.
- **Protocol Architecture / ABI Changes:** State layout modifications, protocol fee mechanism updates, or breaking ABI modifications requiring a clean contract deployment.
- **Failed Deployment Recovery:** Recovering from an uninitialized, corrupted, or misconfigured deployment on testnet or mainnet.

### Authority and Execution Roles

Redeploying the contract is a critical operational procedure requiring strict access controls and multisig/maintainer sign-off:
- **Authority:** Core Project Maintainers and Security Lead consensus. On mainnet, execution requires approval from at least two core maintainers.
- **Executor:** Authorized DevOps Engineer or Release Engineer possessing access to deployment wallets holding sufficient XLM network reserves and credentials to configure production secrets.
- **Notification Requirement:** Notify all bounty maintainers, contributors, and the on-call team before initiating redeployment on mainnet (see [Incident Response Notification Chain](#notification-chain)).

### Handling In-Flight Escrows

Because a new contract deployment instantiates a fresh contract ID with empty state, escrows locked in the existing contract do not automatically migrate. Follow these explicit handling rules based on escrow status:

1. **Inventory All In-Flight Escrows:**
   Export existing bounties and their statuses from the current contract and backend store before cutting over:
   ```bash
   soroban contract invoke \
     --id $CURRENT_CONTRACT_ID \
     --source $MAINTAINER_SECRET_KEY \
     --network $SOROBAN_NETWORK_URL \
     -- \
     get_all_bounties --start 1 --limit 100
   ```
2. **Open / Reserved Bounties (Not Yet Submitted):**
   - Maintainers should refund unallocated or unsubmitted bounties on the old contract via `refund_bounty`:
     ```bash
     soroban contract invoke \
       --id $CURRENT_CONTRACT_ID \
       --source $MAINTAINER_SECRET_KEY \
       --network $SOROBAN_NETWORK_URL \
       -- \
       refund_bounty --bounty_id $BOUNTY_ID
     ```
   - Recreate the bounties on the newly deployed contract with equivalent parameters and fund them under the new contract ID.
3. **Submitted / Pending Review Bounties:**
   - Allow maintainers a grace period to review and call `release_bounty` on the old contract so contributors receive their earned payouts from the existing escrow.
   - If maintainers cannot release payouts before cutover, coordinate with maintainers to refund on the old contract and immediately reissue/release directly on the new contract.
4. **Disputed Bounties:**
   - **If Arbiter Key is Intact:** Existing arbiter resolves in-flight disputes on the old contract before cutover via `resolve_dispute`.
   - **If Arbiter Key is Compromised:** Freeze interactions with the old contract (pause if emergency pause was enabled, or stop backend indexer/relayer routes to it). Coordinate off-chain restitution or manual refunding if maintainer keys permit, and document manual reconciliation in `data/bounties.audit.json`.
5. **Finalized (Released / Refunded / Expired) Bounties:**
   - No token balance remains locked in contract escrow for finalized bounties. Retain on-chain records and backend JSON archives for historical indexing and audit compliance.

### Prerequisites

- Rust toolchain with `wasm32-unknown-unknown` target installed
- Stellar CLI (`stellar`) and Soroban CLI (`soroban`) installed
- Access to Stellar network RPC (`SOROBAN_NETWORK_URL`, e.g., Futurenet, Testnet, or Mainnet)
- Deployer wallet secret key with sufficient XLM for deployment and transaction fees
- Arbiter public key (`ARBITER_ADDRESS`), Fee Recipient address, and dispute window configuration
- Access to backend hosting environment (Railway, Render, Docker, or systemd) and frontend deployment pipeline

### Step-by-Step Redeployment Procedure

1. **Prepare the environment**

   ```bash
   # Navigate to contracts directory
   cd /path/to/stellar-bounty-board/contracts

   # Ensure target is installed
   rustup target add wasm32-unknown-unknown

   # Set the network environment
   export SOROBAN_NETWORK_URL="https://rpc-futurenet.stellar.org"  # or testnet / mainnet
   ```

2. **Build and optimize the contract**

   ```bash
   # Build release WASM
   cargo build --target wasm32-unknown-unknown --release

   # Optimize WASM bytecode for deployment
   soroban contract optimize \
     --wasm target/wasm32-unknown-unknown/release/stellar_bounty_board.wasm \
     --wasm-out target/wasm32-unknown-unknown/release/stellar_bounty_board_opt.wasm
   ```

3. **Deploy and initialize the contract**

   ```bash
   # Deploy contract WASM to the Stellar network
   NEW_CONTRACT_ID=$(soroban contract deploy \
     --wasm target/wasm32-unknown-unknown/release/stellar_bounty_board_opt.wasm \
     --source $DEPLOYER_SECRET_KEY \
     --network $SOROBAN_NETWORK_URL)

   echo "Deployed contract ID: $NEW_CONTRACT_ID"

   # Initialize contract parameters (sets admin, fee recipient, and arbiter)
   soroban contract invoke \
     --id $NEW_CONTRACT_ID \
     --source $DEPLOYER_SECRET_KEY \
     --network $SOROBAN_NETWORK_URL \
     -- \
     initialize \
     --fee_recipient $FEE_RECIPIENT_ADDRESS \
     --arbiter $ARBITER_ADDRESS \
     --dispute_window 86400
   ```

4. **Regenerate frontend TypeScript bindings**

   Whenever the contract is rebuilt or redeployed, propagate contract ABI definitions into the frontend bindings to ensure type and interface consistency:

   ```bash
   # From the repository root
   npm run gen:bindings

   # Verify bindings diff and ensure no unexpected ABI drift
   git diff frontend/src/generated
   ```

5. **Propagate Contract ID to backend configuration**

   Update the contract ID across backend services, workers, and indexers:

   - **Environment Variables:**
     ```bash
     export SOROBAN_CONTRACT_ID=$NEW_CONTRACT_ID
     export CONTRACT_ID=$NEW_CONTRACT_ID
     ```
   - **Local / Bare Metal (`.env` or systemd):**
     Update `SOROBAN_CONTRACT_ID` in `.env` and `/etc/systemd/system/stellar-bounty-board-backend.service.d/override.conf`:
     ```ini
     SOROBAN_CONTRACT_ID=CC...<NEW_CONTRACT_ID>...
     ```
   - **Docker / Container Deployments:**
     Update `.env` or `docker-compose.yml` service environment definitions:
     ```yaml
     environment:
       - SOROBAN_CONTRACT_ID=CC...<NEW_CONTRACT_ID>...
     ```
   - **Cloud Platforms (Railway / Render / Kubernetes):**
     Update `SOROBAN_CONTRACT_ID` in the platform dashboard or secret manager for both the API backend and Soroban event indexer worker (`backend/worker`).

6. **Propagate Contract ID & configuration to frontend bindings**

   - **Client Bindings & Environment:**
     If the frontend interacts with the contract directly or through SDK bindings, verify and update frontend environment variables:
     ```bash
     VITE_CONTRACT_ID=$NEW_CONTRACT_ID
     VITE_ARBITER_ADDRESS=$ARBITER_ADDRESS
     ```
   - **Rebuild and Deploy Frontend:**
     Trigger a frontend build and deployment (e.g., Vercel, Netlify, or static server):
     ```bash
     cd frontend
     npm run build
     ```
   - Verify frontend tests pass with the new generated bindings:
     ```bash
     npm run test
     ```

7. **Restart backend and worker services**

   ```bash
   # If using systemd
   sudo systemctl restart stellar-bounty-board-backend
   sudo systemctl restart stellar-bounty-board-worker

   # If using Docker
   docker-compose restart backend worker

   # If using cloud platforms: trigger a service redeploy after updating environment variables
   ```

8. **Verify deployment & end-to-end propagation**

   ```bash
   # 1. Check backend deep health check (verifies RPC, contract ID, and arbiter address)
   curl -s https://your-backend.example.com/api/health/deep | jq .

   # 2. Verify contract responsiveness via CLI
   soroban contract invoke \
     --id $NEW_CONTRACT_ID \
     --source $DEPLOYER_SECRET_KEY \
     --network $SOROBAN_NETWORK_URL \
     -- \
     get_arbiter

   # 3. Check worker event indexer logs
   # Ensure the indexer starts polling from the new contract without RPC errors
   ```

### Expected Output

- Contract deploys successfully and emits a valid Soroban Contract ID (`C...`).
- `initialize` succeeds, configuring the fee recipient, arbiter, and dispute window.
- `npm run gen:bindings` cleanly generates `frontend/src/generated/types.ts`.
- Deep health check (`/api/health/deep`) returns `"status": "ok"` with all subsystem components reporting healthy.
- Backend and event worker process transactions against `$NEW_CONTRACT_ID`.

### Rollback

If issues are detected post-deployment prior to final migration cutover:

```bash
# Revert backend and worker configuration to previous contract ID
export SOROBAN_CONTRACT_ID=$OLD_CONTRACT_ID
export CONTRACT_ID=$OLD_CONTRACT_ID

# Revert frontend environment variables and redeploy frontend if needed
# Restart backend services
sudo systemctl restart stellar-bounty-board-backend
sudo systemctl restart stellar-bounty-board-worker
```

### Important Notes

- Contract deployment is irreversible on Stellar mainnet. Always rehearse deployment and state cutover on Testnet or Futurenet first.
- Keep an immutable log of all historical contract IDs, deployer addresses, and initialization transaction hashes for compliance and tracking.
- Do not shut down or orphan old contract escrows until in-flight funds have been released or refunded.

---

## Incident Response: Compromised Arbiter Key

**Use case:** The arbiter's Stellar private key has been compromised or is suspected to be compromised. This is a critical security incident requiring immediate action.

### Current Contract Limitations

**IMPORTANT:** The current contract implementation does **NOT** include:

- A pause/emergency stop function
- An `set_arbiter` function for rotating the arbiter address
- Timelock-protected admin functions

Therefore, the primary mitigation for a compromised arbiter key is **contract redeployment** with a new arbiter address.

### Prerequisites

- Access to the backend server
- Access to Stellar network (testnet or mainnet)
- New Stellar keypair for the replacement arbiter (generated securely)
- Wallet with sufficient XLM for contract deployment fees
- List of active bounties and their current status
- Backup of current bounty data (for migration if needed)

### Immediate Containment Steps

**Step 1: Verify the compromise**

```bash
# Check recent arbiter transactions on the blockchain
# Look for unauthorized dispute resolutions or suspicious activity
# Use Stellar Explorer or soroban contract query tools

# Query recent contract events
soroban contract events \
  --id $CONTRACT_ID \
  --network $SOROBAN_NETWORK_URL \
  --limit 50
```

**Step 2: Assess impact**

```bash
# Identify all bounties in disputed status
# These are the most vulnerable to malicious arbiter actions

# Get all bounties and check for disputed status
soroban contract invoke \
  --id $CONTRACT_ID \
  --source YOUR_SECRET_KEY \
  --network $SOROBAN_NETWORK_URL \
  -- \
  get_all_bounties \
  --start 1 \
  --limit 50
```

**Step 3: Notify stakeholders (see Notification Chain below)**

- Send initial notification to the on-call security team
- Escalate to project maintainers
- Alert affected bounty maintainers and contributors (if any disputed bounties)

### Arbiter Rotation Procedure

Since the contract lacks a built-in arbiter rotation function, follow this redeployment procedure:

**Step 1: Generate a new arbiter keypair**

```bash
# Generate a new secure keypair for the replacement arbiter
# Use a secure method (hardware wallet, air-gapped machine, etc.)
soroban keys generate new_arbiter

# Store the secret key securely (NEVER commit to git)
# Record the public key for contract initialization
NEW_ARBITER_PUBLIC_KEY="GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
```

**Step 2: Backup current contract state**

```bash
# Export all bounty data from the current contract
# This is critical for potential migration
cd /path/to/stellar-bounty-board/contracts

# Create a backup script to export all bounties
python3 << 'EOF'
import subprocess
import json

CONTRACT_ID="YOUR_CURRENT_CONTRACT_ID"
NETWORK="https://rpc-futurenet.stellar.org"  # or mainnet

# Get next bounty ID to know total count
result = subprocess.run([
    "soroban", "contract", "invoke",
    "--id", CONTRACT_ID,
    "--network", NETWORK,
    "--", "get_next_bounty_id"
], capture_output=True, text=True)

print(f"Next bounty ID: {result.stdout}")

# Export all bounties
# (You may need to paginate through results)
EOF
```

**Step 3: Deploy new contract with new arbiter**

```bash
# Navigate to contracts directory
cd /path/to/stellar-bounty-board/contracts

# Build the contract
cargo build --target wasm32-unknown-unknown --release

# Optimize the WASM file
soroban contract optimize target/wasm32-unknown-unknown/release/stellar_bounty_board.wasm \
  --wasm target/wasm32-unknown-unknown/release/stellar_bounty_board_opt.wasm

# Deploy the new contract
NEW_CONTRACT_ID=$(soroban contract deploy \
  --wasm target/wasm32-unknown-unknown/release/stellar_bounty_board_opt.wasm \
  --source YOUR_DEPLOYER_SECRET_KEY \
  --network $SOROBAN_NETWORK_URL)

echo "New contract deployed with ID: $NEW_CONTRACT_ID"

# Initialize with the NEW arbiter address
soroban contract invoke \
  --id $NEW_CONTRACT_ID \
  --source YOUR_DEPLOYER_SECRET_KEY \
  --network $SOROBAN_NETWORK_URL \
  -- \
  initialize \
  --fee_recipient FEE_RECIPIENT_ADDRESS \
  --arbiter $NEW_ARBITER_PUBLIC_KEY \
  --dispute_window DISPUTE_WINDOW_SECONDS
```

**Step 4: Update environment configuration**

```bash
# Update the backend environment with the new contract ID
export SOROBAN_CONTRACT_ID=$NEW_CONTRACT_ID

# If using Railway/Render, update in the dashboard
# If using Docker, update docker-compose.yml or .env
# If using systemd, update the service environment file
```

**Step 5: Migrate active bounties (if necessary)**

```bash
# For each active bounty, recreate it on the new contract
# This requires maintainer cooperation and re-funding

# Example: Recreate a bounty
soroban contract invoke \
  --id $NEW_CONTRACT_ID \
  --source MAINTAINER_SECRET_KEY \
  --network $SOROBAN_NETWORK_URL \
  -- \
  create_bounty \
  --maintainer MAINTAINER_ADDRESS \
  --token TOKEN_ADDRESS \
  --amount AMOUNT_IN_STROOPS \
  --repo "org/repo" \
  --issue_number 123 \
  --title "Bounty Title" \
  --deadline UNIX_TIMESTAMP \
  --protocol_fee_bps FEE_BASIS_POINTS
```

**Step 6: Restart the backend service**

```bash
# Restart to pick up the new contract ID
sudo systemctl restart stellar-bounty-board-backend

# Or for Docker
docker-compose restart backend
```

**Step 7: Verify the deployment**

```bash
# Check backend health
curl https://your-backend.example.com/api/health

# Verify the new contract is accessible
curl https://your-backend.example.com/api/bounties

# Verify the new arbiter is set
soroban contract invoke \
  --id $NEW_CONTRACT_ID \
  --source YOUR_SECRET_KEY \
  --network $SOROBAN_NETWORK_URL \
  -- \
  get_arbiter
```

### Notification Chain

**Immediate (within 1 hour of detection):**

1. **On-call Security Lead** - Primary contact for incident coordination
2. **Project Maintainer** - Technical decision-making and approval
3. **DevOps Engineer** - For contract deployment and infrastructure changes

**Within 4 hours:** 4. **Affected Bounty Maintainers** - If there are active disputed bounties 5. **Affected Contributors** - If their disputed bounties are at risk 6. **Stellar Foundation Security Team** - If mainnet deployment and significant funds at risk

**Within 24 hours:** 7. **Community Announcement** - Public disclosure (if required by policy) 8. **Post-Mortem Team** - Schedule incident review

**Escalation Matrix:**

- **If unable to reach On-call Security Lead:** Escalate to Project Maintainer
- **If unable to reach Project Maintainer:** Escalate to Stellar Foundation contact
- **If funds are actively being drained:** Immediate emergency contact all stakeholders

### Post-Incident Review Checklist

**Technical Review:**

- [ ] Root cause analysis completed (how was the key compromised?)
- [ ] Contract redeployment verified and tested
- [ ] All active bounties successfully migrated or recreated
- [ ] New arbiter key stored securely (hardware wallet recommended)
- [ ] Audit logs reviewed for any unauthorized transactions
- [ ] Contract code reviewed for adding pause/rotation features

**Process Review:**

- [ ] Notification chain executed correctly
- [ ] Response time documented
- [ ] Communication with affected parties completed
- [ ] Public disclosure (if required) completed

**Security Improvements:**

- [ ] Arbiter key storage procedures updated
- [ ] Multi-signature or timelock protection considered for future
- [ ] Contract upgrade path documented
- [ ] Pause/emergency stop function added to contract roadmap
- [ ] Arbiter rotation function added to contract roadmap
- [ ] Regular key rotation schedule established

**Documentation:**

- [ ] Incident timeline documented
- [ ] Lessons learned captured
- [ ] Runbook updated based on incident findings
- [ ] Security policy updated if needed

### Expected Outcome

- Compromised arbiter key is no longer associated with the active contract
- New contract is deployed with a secure arbiter address
- All stakeholders are notified of the incident and resolution
- Active bounties are preserved or recreated on the new contract
- Post-incident review identifies improvements to prevent recurrence

### Important Notes

- **Contract redeployment is the only current mitigation** since pause and arbiter rotation features are not implemented
- **Consider adding these features to the contract** for future incidents:
  - Emergency pause function (callable by admin or timelock-protected)
  - `set_arbiter` function with timelock protection
  - Multi-signature requirements for critical operations
- **Hardware wallets** are strongly recommended for arbiter key storage
- **Regular key rotation** should be scheduled (e.g., quarterly) even if no compromise is suspected
- **Monitor contract events** regularly for suspicious arbiter activity

### Future Improvements

When contract upgrades are possible, prioritize implementing:

1. **Emergency Pause Function**

   ```rust
   // Proposed addition to contract
   pub fn pause_contract(env: Env, admin: Address) {
       admin.require_auth();
       // Check admin is authorized
       // Set paused flag in storage
   }
   ```

2. **Arbiter Rotation with Timelock**

   ```rust
   // Proposed addition to contract
   pub fn set_arbiter(env: Env, new_arbiter: Address, effective_at: u64) {
       // Current arbiter must authorize
       // Change takes effect after timelock period
       // Allows cancellation during timelock window
   }
   ```

3. **Multi-Signature Protection**
   - Require multiple signatures for critical operations
   - Reduce single point of failure risk

---

## Reseed Local Test Data Deterministically

**Use case:** You need a known-good local dataset — stable IDs, valid status histories, and one fixture per lifecycle state — to reproduce a bug, run the backend locally, or exercise the UI without touching live funds.

### Prerequisites

- A clean checkout of the repository (no uncommitted changes to `scripts/` or `backend/data/`)
- Node.js and npm installed
- No backend process holding port 3001 (see [Reset Bounty Store](#reset-bounty-store), step 4)

### Fixed Seed Inputs

The seeding script derives every ID from a fixed seed, so two runs from a clean checkout produce byte-identical output. Do not edit these inputs to "make it work" — if the output differs, the checkout is dirty or the script changed.

| Input | Value | Purpose |
| --- | --- | --- |
| Seed string | `sbb-local-seed-v1` | Salt for all deterministic ID derivation |
| ID scheme | `BNT-<4-digit zero-padded index>` | Bounty IDs, assigned in fixture order |
| Audit ID scheme | `AUD-<4-digit zero-padded index>` | Audit entries, assigned in append order |
| Timestamps | Fixed epoch base `1700000000`, +3600s per transition | Deterministic `reservedAt`, `submittedAt`, event times |
| Maintainer | `GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF` | Same key as the other runbook procedures |
| Contributor | `GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB` | Fixture contributor |
| Arbiter | `GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC` | Fixture arbiter |
| Token | Native XLM (test asset only) | No live funds are moved or required |

### Expected Fixtures

Each fixture has a complete, valid status history — no fixture jumps states, and every transition has a matching audit entry.

| ID | Issue | Status | History |
| --- | --- | --- | --- |
| `BNT-0001` | 101 | `open` | `open` |
| `BNT-0002` | 102 | `reserved` | `open` → `reserved` |
| `BNT-0003` | 103 | `submitted` | `open` → `reserved` → `submitted` |
| `BNT-0004` | 104 | `disputed` | `open` → `reserved` → `submitted` → `disputed` |
| `BNT-0005` | 105 | `refunded` | `open` → `reserved` → `refunded` |

### Steps

1. **Confirm the checkout is clean**

   ```bash
   git status --porcelain scripts/ backend/data/
   # Expected: no output
   ```

2. **Run the seeding script**

   ```bash
   npm run seed:local
   # or, directly:
   npx tsx scripts/seed-local-data.ts
   ```

3. **Verify determinism**

   ```bash
   # Hash the seeded store, reseed, and compare
   sha256sum backend/data/bounties.json backend/data/bounties.audit.json > /tmp/seed-a.txt
   npm run seed:local
   sha256sum backend/data/bounties.json backend/data/bounties.audit.json > /tmp/seed-b.txt
   diff /tmp/seed-a.txt /tmp/seed-b.txt && echo "deterministic"
   ```

4. **Verify the fixture statuses**

   ```bash
   node -e "for (const b of require('./backend/data/bounties.json')) console.log(b.id, b.status)"
   # Expected:
   # BNT-0001 open
   # BNT-0002 reserved
   # BNT-0003 submitted
   # BNT-0004 disputed
   # BNT-0005 refunded
   ```

5. **Start the backend and check the API**

   ```bash
   npx tsx src/index.ts
   curl -s http://localhost:3001/api/bounties | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d["total"], sorted(b["status"] for b in d["data"]))'
   # Expected: 5 ['disputed', 'open', 'refunded', 'reserved', 'submitted']
   ```

### Expected Output

- `bounties.json` contains exactly five bounties, `BNT-0001` through `BNT-0005`, in that order
- `bounties.audit.json` contains one entry per transition listed above, with IDs `AUD-0001` onward
- Re-running the script from a clean checkout produces identical file hashes
- No network calls, no signing, and no live funds are involved

### Rollback

The seed script only writes `backend/data/bounties.json` and `backend/data/bounties.audit.json`. Restore prior contents from your backup (see [Reset Bounty Store](#reset-bounty-store)) or delete both files to fall back to the backend's default sample data.

---

## Recover from Testnet/Mainnet Network Mismatch

**Use case:** A deployment or script run fails its preflight check because the configured network passphrase does not match the network the configured contract ID lives on — most commonly a mainnet passphrase paired with a testnet contract ID (or the reverse). The run must stop before signing any transaction or moving any funds.

### What the Preflight Check Does

Before any transaction is built, the tooling compares `SOROBAN_NETWORK_PASSPHRASE` against the network recorded for `SOROBAN_CONTRACT_ID`. On mismatch it:

1. Prints both values and the detected network for each
2. Exits non-zero with a message naming the mismatched variable
3. Aborts **before** signing, submitting, or moving funds — no transaction is built, so reruns are safe

### Steps

1. **Read the preflight error**

   ```bash
   npm run deploy:testnet
   # Expected (example):
   # ERROR: network mismatch — SOROBAN_NETWORK_PASSPHRASE is "Public Global Stellar Network ; September 2015" (mainnet)
   #        but SOROBAN_CONTRACT_ID C... resolves to testnet.
   #        No transaction was signed or submitted. Fix the configuration and rerun.
   ```

   If you do not see the "No transaction was signed or submitted" line, stop and treat it as a bug — do not rerun until you understand why.

2. **Confirm the intended target**

   Decide whether this run is meant for testnet or mainnet. Everything below follows from that answer; do not mix the two.

3. **Correct the configuration**

   **If the run should target testnet** (the contract ID is correct, the passphrase is wrong):

   ```bash
   export SOROBAN_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
   export SOROBAN_NETWORK_URL="https://soroban-testnet.stellar.org"
   ```

   **If the run should target mainnet** (the passphrase is correct, the contract ID is wrong):

   ```bash
   # Replace with the mainnet contract ID from your deployment record
   export SOROBAN_CONTRACT_ID="C...<mainnet contract id>..."
   export SOROBAN_NETWORK_URL="https://soroban-mainnet.stellar.org"
   ```

   Also update the same variables wherever they are persisted (`.env`, `docker-compose.yml`, systemd override, or the Railway/Render dashboard) so the next run does not regress.

4. **Rerun and confirm the preflight passes**

   ```bash
   npm run deploy:testnet
   # Expected: preflight OK, then the normal deployment output
   ```

   Reruns are safe: the preflight aborts before signing or moving funds, so a failed attempt leaves no partial transaction behind.

### Expected Output

- Mismatched runs exit non-zero with a message naming the offending variable
- No transaction hash is produced and no funds move on a mismatched run
- After correcting the configuration, the preflight passes and the run proceeds normally
- Repeated runs with a consistent configuration are idempotent

### Rollback

If you changed the wrong variable, restore the previous values from your deployment record and rerun. Because mismatched runs never sign, there is nothing on-chain to undo.

### Important Notes

- Never "fix" a mismatch by pointing a testnet contract ID at mainnet tooling or vice versa — the contract ID is the source of truth for which network holds the state.
- Keep `SOROBAN_NETWORK_PASSPHRASE`, `SOROBAN_NETWORK_URL`, and `SOROBAN_CONTRACT_ID` together in one place per environment so they cannot drift apart.
- Tests for this behavior use mocked RPC only; no live funds are used.

---

## Update OpenAPI Snapshot

**Use case:** Update the OpenAPI snapshot test after intentionally modifying the API (adding/removing routes, changing schemas, etc.).

### Prerequisites

- Access to the backend codebase
- Node.js and npm installed
- Understanding of the API changes being made

### Steps

1. **Make your API changes**

   ```bash
   # Modify routes, schemas, or OpenAPI definitions in backend/src/docs/openapi.ts
   # Update validation schemas in backend/src/validation/schemas.ts if needed
   ```

2. **Review the changes**

   ```bash
   # Check what changed in the generated OpenAPI spec
   npm run gen:openapi
   # Compare docs/openapi.generated.json with the previous version
   ```

3. **Update the snapshot**

   ```bash
   # Navigate to the backend directory
   cd backend

   # Run tests with the -u flag to update snapshots
   npm run test -- -u
   # or
   vitest run -u

   # To update only the OpenAPI snapshot:
   npm run test -- openapi.snapshot.test.ts -u
   ```

4. **Verify the snapshot update**

   ```bash
   # Run the snapshot test without -u to ensure it passes
   npm run test -- openapi.snapshot.test.ts
   ```

5. **Run the contract test**

   ```bash
   # Ensure the live-route validation test also passes
   npm run test -- openapi.contract.test.ts
   ```

6. **Commit the changes**
   ```bash
   # Commit both the API changes and the updated snapshot
   git add backend/src/docs/openapi.ts
   git add backend/test/__snapshots__/openapi.snapshot.test.ts.snap
   git add docs/openapi.generated.json  # if you regenerated it
   git commit -m "feat: add new API endpoint and update OpenAPI snapshot"
   ```

### Expected Output

- Snapshot test passes after update
- Contract test passes (validates live routes match schemas)
- Both the snapshot file and any generated OpenAPI spec are committed

### Important Notes

- **Always review changes** before updating the snapshot to ensure they are intentional
- **Both tests must pass**: The snapshot test catches generation drift, the contract test catches route drift
- **Commit the snapshot**: The snapshot file should be committed with your API changes
- **CI/CD integration**: Ensure CI runs both tests to prevent accidental API drift

### Troubleshooting

**Snapshot test fails after update:**

```bash
# If the snapshot still doesn't match, check for:
# - Typos in the snapshot file
# - Incomplete snapshot update (run with -u again)
# - Environment-specific values in the spec (should be mocked)
```

**Contract test fails but snapshot passes:**

```bash
# This means your routes don't match your schemas
# Check that:
# - Route handlers return data matching the Zod schemas
# - Validation schemas are correctly registered in openapi.ts
# - Response format is consistent
```

**Both tests fail:**

```bash
# This suggests a fundamental issue with the API changes
# Review:
# - Did you break existing routes?
# - Are schema changes backward compatible?
# - Did you update both the implementation and documentation?
```

### Related Files

- `backend/test/openapi.snapshot.test.ts` - Snapshot test implementation
- `backend/test/__snapshots__/openapi.snapshot.test.ts.snap` - Snapshot file
- `backend/test/openapi.contract.test.ts` - Live-route validation test
- `backend/src/docs/openapi.ts` - OpenAPI spec generation
- `docs/openapi.generated.json` - Generated OpenAPI spec

---

## Additional Resources

- [Deployment Guide](./docs/deployment.md) - Full deployment documentation
- [Architecture Documentation](./docs/ARCHITECTURE.md) - System architecture and data flow
- [ONBOARDING.md](./ONBOARDING.md) - Development setup guide

## Emergency Contacts

If you encounter an issue not covered in this runbook:

- Check the [GitHub Issues](https://github.com/ritik4ever/stellar-bounty-board/issues) for similar problems
- If none exists, open an issue in the GitHub repository
- Contact the maintainers via the project's communication channels

To contribute a fix, follow the canonical contribution process in [CONTRIBUTING.md](./CONTRIBUTING.md): comment on the issue to claim it, fork the repo, create a feature branch, and open a PR referencing the issue (`Closes #<issue>`). The same process is used across the [wave-4](docs/wave-4.md#how-to-contribute), [wave-5](docs/wave-5.md#how-to-contribute), and [wave-6](docs/wave-6.md#how-to-contribute) backlogs.
