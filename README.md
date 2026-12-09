# P4OneGT
Version control for PSDs on Photoshop, powered by Perforce P4 One.

![App Screenshot](images/preview.png)

---

## Workflow Overview

When creating a new workspace from an active document:

1. **Document Check:** Verifies if the current Photoshop document is saved (or bypasses validation if *Force create workspace* is checked).
2. **Directory Creation:** Creates a subfolder in the current document directory based on your specified input name.
3. **Workspace Initialization:** Copies/relocates the active `.psd` file into the new workspace folder.
4. **Git Versioning:** Includes the file in the repository, stages the target PSD, and generates the baseline version (`v1`).

### Limitation
Multi file workspace, while technically works, is something I do not recommended doing. I do not have long experience with assets version control so I have no idea how to implement in this plugin.

---

## Technical Setup & Development

### Prerequisites

* **Adobe Photoshop** (tested on 27.9.1)
* **Perforce P4 One** (tested on v2026.2.0)
* **PlayerDebugMode** enabled on your system to run unsigned CEP extensions:
* **Windows (Registry):**
```text
HKEY_CURRENT_USER\Software\Adobe\CSXS.11\PlayerDebugMode = "1"

```

### Installation

1. Clone or copy the repository directly into your local Adobe CEP extensions folder:
* **Windows:** `C:\Users\<Username>\AppData\Roaming\Adobe\CEP\extensions\p4onegt`
2. Open or restart **Adobe Photoshop**.
3. Access the extension via the menu bar:
`Window` → `Extensions` → `P4ONE GT`.