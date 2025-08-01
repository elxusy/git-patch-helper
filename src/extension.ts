import * as vscode from 'vscode';
import { exec } from 'child_process';
import * as path from 'path';

function statusToEmoji(status: string): string {
  switch (status) {
    case 'A': return '🟢';
    case 'M': return '🟡';
    case 'D': return '🔴';
    case 'R': return '🔵';
    case 'C': return '🟣';
    case 'U': return '⚪';
    default: return status;
  }
}

interface GitFile {
  status: string;
  filePath: string;
  label: string;
}

interface FileNode {
  name: string;
  fullPath: string;
  status: string;
  isDirectory: boolean;
  children: FileNode[];
}

interface WebviewViewProvider {
  resolveWebviewView(webviewView: any, context: any, token: any): void;
}

class GitPatchWebviewProvider implements WebviewViewProvider {
  public static readonly viewType = 'git-patch-helper-view';

  private files: GitFile[] = [];
  private currentBranch: string = '';
  private availableBranches: string[] = [];
  private selectedFiles: Set<string> = new Set();
  private statusFilters: Set<string> = new Set();
  private currentWebview: any = null;

  constructor() {
    // Инициализируем все фильтры по умолчанию
    this.statusFilters = new Set(['A', 'M', 'D', 'R', 'C', 'U']);
    this.loadBranches();
  }

  private async loadBranches(): Promise<void> {
    const workspacePath = vscode.workspace.workspaceFolders?.[0].uri.fsPath;
    if (!workspacePath) return;

    return new Promise((resolve) => {
      exec('git branch -r', { cwd: workspacePath }, (err, stdout) => {
        if (!err) {
          this.availableBranches = stdout.split('\n')
            .filter(line => line.trim())
            .map(line => line.trim().replace('origin/', ''))
            .filter(branch => branch && branch !== 'HEAD');
          
          // Автоматически выбираем ветку master, если она доступна, иначе первую доступную ветку
          if (this.availableBranches.length > 0 && !this.currentBranch) {
            const masterBranch = this.availableBranches.find(branch => branch === 'master');
            this.currentBranch = masterBranch || this.availableBranches[0];
            this.loadFiles();
          }
        }
        resolve();
      });
    });
  }

  async fetchBranches() {
    const workspacePath = vscode.workspace.workspaceFolders?.[0].uri.fsPath;
    if (!workspacePath) return;

    return new Promise<void>((resolve) => {
      exec('git fetch', { cwd: workspacePath }, async (err) => {
        if (!err) {
          await this.loadBranches();
          // Обновляем webview
          vscode.commands.executeCommand('gitPatchHelper.refreshWebview');
        }
        resolve();
      });
    });
  }

  selectBranch(branch: string) {
    this.currentBranch = branch;
    this.loadFiles();
  }

  toggleFileSelection(filePath: string) {
    if (this.selectedFiles.has(filePath)) {
      this.selectedFiles.delete(filePath);
    } else {
      this.selectedFiles.add(filePath);
    }
    
    // Обновляем webview после изменения выбора файлов
    if (this.currentWebview) {
      this.updateWebview(this.currentWebview);
    }
  }

  toggleStatusFilter(status: string) {
    if (this.statusFilters.has(status)) {
      this.statusFilters.delete(status);
    } else {
      this.statusFilters.add(status);
    }
  }

  clearFilters() {
    this.statusFilters.clear();
  }

  patchSelectedFiles() {
    if (this.selectedFiles.size === 0) {
      vscode.window.showWarningMessage('Выберите файлы для патчинга');
      return;
    }

    const workspacePath = vscode.workspace.workspaceFolders?.[0].uri.fsPath;
    if (!workspacePath) {
      vscode.window.showErrorMessage('Не открыт workspace с git-репозиторием!');
      return;
    }

    const terminal = vscode.window.createTerminal('Git Patch Helper');
    terminal.show();

    this.selectedFiles.forEach(filePath => {
      const file = this.files.find(f => f.filePath === filePath);
      if (file) {
        let command: string;
        if (file.status === 'A') {
          // Для добавленных файлов - восстанавливаем из ветки (удаляем добавление)
          command = `git checkout ${this.currentBranch} -- "${filePath}"`;
        } else if (file.status === 'D') {
          // Для удаленных файлов - удаляем файл
          command = `git rm "${filePath}"`;
        } else {
          // Для измененных файлов - восстанавливаем из ветки
          command = `git checkout ${this.currentBranch} -- "${filePath}"`;
        }
        terminal.sendText(command);
      }
    });

    // Очищаем выбранные файлы
    this.selectedFiles.clear();
  }

  private loadFiles() {
    const workspacePath = vscode.workspace.workspaceFolders?.[0].uri.fsPath;
    if (!workspacePath) {
      this.files = [];
      return;
    }

    if (!this.currentBranch) {
      vscode.window.showWarningMessage('Ветка не выбрана');
      this.files = [];
      return;
    }

    exec(`git diff --name-status HEAD ${this.currentBranch}`, { cwd: workspacePath }, (err, stdout) => {
      if (err) {
        vscode.window.showErrorMessage('Ошибка git diff: ' + err.message);
        this.files = [];
      } else {
        this.files = stdout.split('\n').filter(Boolean).map(line => {
          const [status, ...rest] = line.split('\t');
          const filePath = rest.join('\t');
          return {
            status,
            filePath,
            label: `${statusToEmoji(status)} ${filePath}`
          };
        });
        
        // Обновляем webview после загрузки файлов
        if (this.currentWebview) {
          this.updateWebview(this.currentWebview);
        }
      }
    });
  }

  private buildFileTree(): FileNode[] {
    const rootNodes: FileNode[] = [];
    const nodeMap = new Map<string, FileNode>();

    // Фильтруем файлы по статусу
    const filteredFiles = this.files.filter(file => 
      this.statusFilters.size === 0 || this.statusFilters.has(file.status)
    );

    filteredFiles.forEach(file => {
      const parts = file.filePath.split('/');
      let currentPath = '';
      
      parts.forEach((part, index) => {
        const isLast = index === parts.length - 1;
        const fullPath = currentPath ? `${currentPath}/${part}` : part;
        
        if (!nodeMap.has(fullPath)) {
          const node: FileNode = {
            name: part,
            fullPath,
            status: isLast ? file.status : '',
            isDirectory: !isLast,
            children: []
            // Убираем parent для избежания циклической структуры
          };
          
          nodeMap.set(fullPath, node);
          
          if (currentPath) {
            const parent = nodeMap.get(currentPath);
            if (parent) {
              parent.children.push(node);
            }
          } else {
            rootNodes.push(node);
          }
        }
        
        currentPath = fullPath;
      });
    });

    return rootNodes;
  }

  public resolveWebviewView(
    webviewView: any,
    context: any,
    _token: any,
  ) {
    // Сохраняем ссылку на webview
    this.currentWebview = webviewView;
    
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: []
    };

    // Загружаем ветки при инициализации
    this.loadBranches().then(() => {
      this.updateWebview(webviewView);
    }).catch(error => {
      console.error('Failed to load branches:', error);
      vscode.window.showErrorMessage('Failed to load branches: ' + error);
    });
    
    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

    webviewView.webview.onDidReceiveMessage((data: any) => {
      switch (data.type) {
        case 'debug':
          break;
        case 'fetchBranches':
          this.fetchBranches();
          break;
        case 'selectBranch':
          this.selectBranch(data.branch);
          this.updateWebview(webviewView);
          break;
        case 'toggleFileSelection':
          this.toggleFileSelection(data.filePath);
          break;
        case 'toggleStatusFilter':
          this.toggleStatusFilter(data.status);
          this.updateWebview(webviewView);
          break;
        case 'clearFilters':
          this.clearFilters();
          this.updateWebview(webviewView);
          break;
        case 'patchSelectedFiles':
          this.patchSelectedFiles();
          this.updateWebview(webviewView);
          break;
      }
    });
  }

  private updateWebview(webviewView: any) {
    const fileTree = this.buildFileTree();
    
    const messageData = {
      type: 'updateData',
      data: {
        currentBranch: this.currentBranch,
        availableBranches: this.availableBranches,
        files: fileTree,
        selectedFiles: Array.from(this.selectedFiles),
        statusFilters: Array.from(this.statusFilters),
        selectedCount: this.selectedFiles.size
      }
    };
    
    webviewView.webview.postMessage(messageData);
  }

  private _getHtmlForWebview(webview: vscode.Webview) {
    const fileTree = this.buildFileTree();
    

    
    return `<!DOCTYPE html>
<html lang="ru">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Git Patch Helper</title>
    <script type="module" src="https://unpkg.com/@vscode/webview-ui-toolkit@1.4.0/dist/index.js"></script>
    <link rel="stylesheet" href="https://unpkg.com/@vscode/codicons@0.0.35/dist/codicon.css">
    <style>
        body {
            padding: 10px;
            font-family: var(--vscode-font-family);
            color: var(--vscode-foreground);
            background-color: var(--vscode-sideBar-background);
            margin: 0;
        }
        
        .header-section {
            display: flex;
            align-items: center;
            justify-content: space-between;
            margin-bottom: 15px;
        }
        
        .branch-field {
            flex: 1;
            margin-right: 10px;
        }
        
        .branch-label {
            font-size: 11px;
            color: var(--vscode-descriptionForeground);
            margin-bottom: 5px;
            text-transform: uppercase;
            font-weight: bold;
        }
        
        .branch-input-container {
            position: relative;
            display: flex;
            align-items: center;
        }
        
        .branch-input {
            flex: 1;
            background-color: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
            border: 1px solid var(--vscode-input-border);
            border-radius: 2px;
            padding: 5px 25px 5px 8px;
            font-size: 12px;
            outline: none;
            cursor: pointer;
        }
        
        .branch-input:focus {
            border-color: var(--vscode-focusBorder);
        }
        
        .dropdown-arrow {
            position: absolute;
            right: 8px;
            top: 50%;
            transform: translateY(-50%);
            color: var(--vscode-descriptionForeground);
            font-size: 10px;
            pointer-events: none;
            transition: transform 0.2s;
            font-family: monospace;
        }
        
        .dropdown-arrow.open {
            transform: translateY(-50%) rotate(180deg);
        }
        
        .refresh-button {
            background-color: var(--vscode-button-background);
            border: none;
            color: var(--vscode-button-foreground);
            cursor: pointer;
            padding: 4px;
            font-size: 12px;
            border-radius: 2px;
            display: flex;
            align-items: center;
            justify-content: center;
            width: 24px;
            height: 24px;
            margin-top: 20px;
            flex-shrink: 0;
            align-self: flex-end;
        }
        
        .refresh-button:hover {
            background-color: var(--vscode-button-hoverBackground);
        }
        
        .branch-dropdown {
            position: absolute;
            top: 100%;
            left: 0;
            right: 0;
            background-color: var(--vscode-dropdown-background);
            border: 1px solid var(--vscode-dropdown-border);
            border-radius: 2px;
            max-height: 200px;
            overflow-y: auto;
            z-index: 1000;
            display: none;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
        }
        
        .branch-dropdown.show {
            display: block !important;
        }
        
        .branch-option {
            padding: 5px 8px;
            cursor: pointer;
            font-size: 12px;
        }
        
        .branch-option:hover {
            background-color: var(--vscode-list-hoverBackground);
        }
        
        .filters-section {
            margin-bottom: 15px;
        }
        
        .filters-title {
            font-size: 12px;
            font-weight: bold;
            margin-bottom: 8px;
            cursor: pointer;
            display: flex;
            align-items: center;
        }
        
        .filters-content {
            display: none;
            margin-left: 10px;
        }
        
        .filter-item {
            display: flex;
            align-items: center;
            margin-bottom: 5px;
            font-size: 11px;
            cursor: pointer;
            padding: 2px 4px;
            border-radius: 2px;
            transition: background-color 0.2s ease;
        }
        
        .filter-item:hover {
            background-color: var(--vscode-list-hoverBackground);
        }
        
        .filter-checkbox {
            margin-right: 5px;
            transition: color 0.2s ease;
        }
        
        .filter-checkbox:hover {
            color: var(--vscode-checkbox-foreground) !important;
        }
        
        .files-section {
            margin-bottom: 15px;
        }
        
        .files-title {
            font-size: 12px;
            font-weight: bold;
            margin-bottom: 8px;
            cursor: pointer;
        }
        
        .files-content {
            display: none;
            margin-left: 10px;
        }
        
        .file-item {
            display: flex;
            align-items: center;
            margin-bottom: 3px;
            font-size: 11px;
            cursor: pointer;
            padding: 2px 4px;
            border-radius: 2px;
            transition: background-color 0.2s ease;
        }
        
        .file-item:hover {
            background-color: var(--vscode-list-hoverBackground);
        }
        
        .file-item.selected {
            background-color: var(--vscode-list-activeSelectionBackground);
        }
        
        .file-checkbox {
            margin-right: 5px;
            transition: color 0.2s ease;
        }
        
        .file-checkbox:hover {
            color: var(--vscode-checkbox-foreground) !important;
        }
        
        .file-status {
            margin-right: 5px;
        }
        
        .patch-button {
            width: 100%;
            background-color: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none;
            padding: 8px;
            border-radius: 2px;
            cursor: pointer;
            font-size: 12px;
            margin-top: 10px;
        }
        
        .patch-button:hover {
            background-color: var(--vscode-button-hoverBackground);
        }
        
        .patch-button:disabled {
            background-color: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
            cursor: not-allowed;
        }
        
        .no-changes {
            font-size: 11px;
            color: var(--vscode-descriptionForeground);
            text-align: center;
            padding: 10px;
        }
    </style>
</head>
<body>
    <div class="header-section">
        <div class="branch-field">
            <div class="branch-label">ВЕТКА-ИСТОЧНИК</div>
            <div class="branch-input-container">
                <input type="text" class="branch-input" id="branchInput" placeholder="Выберите ветку..." readonly>
                <span class="dropdown-arrow" id="dropdownArrow">
                    <span class="codicon codicon-chevron-down" style="vertical-align: text-bottom;"></span>
                </span>
                <div class="branch-dropdown" id="branchDropdown">
                    ${this.availableBranches.length > 0 ? 
                      this.availableBranches.map(branch => 
                        `<div class="branch-option" data-branch="${branch}">${branch}</div>`
                      ).join('') : 
                      '<div class="branch-option" style="color: var(--vscode-descriptionForeground);">Загрузка веток...</div>'
                    }
                </div>
            </div>
        </div>
        <button class="refresh-button" id="refreshButton" title="Обновить ветки">⟳</button>
    </div>
    
    <div class="filters-section">
        <div class="filters-title" id="filtersTitle">
            <span class="codicon codicon-filter" style="vertical-align: text-bottom; margin-right: 4px;"></span> Фильтры
        </div>
        <div class="filters-content" id="filtersContent" style="display: block;">
            <div class="filter-item" data-status="A">
                <span class="filter-checkbox codicon codicon-check" data-status="A" style="vertical-align: text-bottom; margin-right: 4px; cursor: pointer; color: var(--vscode-checkbox-foreground);"></span>
                <span>🟢 Добавленные</span>
            </div>
            <div class="filter-item" data-status="D">
                <span class="filter-checkbox codicon codicon-check" data-status="D" style="vertical-align: text-bottom; margin-right: 4px; cursor: pointer; color: var(--vscode-checkbox-foreground);"></span>
                <span>🔴 Удалённые</span>
            </div>
            <div class="filter-item" data-status="M">
                <span class="filter-checkbox codicon codicon-check" data-status="M" style="vertical-align: text-bottom; margin-right: 4px; cursor: pointer; color: var(--vscode-checkbox-foreground);"></span>
                <span>🟡 Изменённые</span>
            </div>
            <div class="filter-item" data-status="R">
                <span class="filter-checkbox codicon codicon-check" data-status="R" style="vertical-align: text-bottom; margin-right: 4px; cursor: pointer; color: var(--vscode-checkbox-foreground);"></span>
                <span>🔵 Переименованные</span>
            </div>
            <div class="filter-item" data-status="C">
                <span class="filter-checkbox codicon codicon-check" data-status="C" style="vertical-align: text-bottom; margin-right: 4px; cursor: pointer; color: var(--vscode-checkbox-foreground);"></span>
                <span>🟣 Скопированные</span>
            </div>
            <div class="filter-item" data-status="U">
                <span class="filter-checkbox codicon codicon-check" data-status="U" style="vertical-align: text-bottom; margin-right: 4px; cursor: pointer; color: var(--vscode-checkbox-foreground);"></span>
                <span>⚪ Обновлённые</span>
            </div>
        </div>
    </div>
    
    <div class="files-section">
        <div class="files-title" id="filesTitle">
            <span class="codicon codicon-folder" style="vertical-align: text-bottom; margin-right: 4px;"></span> Файлы
        </div>
        <div class="files-content" id="filesContent" style="display: block;">
            ${this.renderFileTree(fileTree)}
        </div>
    </div>
    
    <button class="patch-button" id="patchButton" disabled>
        <span class="codicon codicon-check" style="vertical-align: text-bottom; margin-right: 4px;"></span> Патчить выбранные (0)
    </button>
    
    <script>
        const vscode = acquireVsCodeApi();
        
        function statusToEmoji(status) {
            switch (status) {
                case 'A': return '🟢';
                case 'M': return '🟡';
                case 'D': return '🔴';
                case 'R': return '🔵';
                case 'C': return '🟣';
                case 'U': return '⚪';
                default: return status;
            }
        }
        
        function initializeEventListeners() {
            const branchInput = document.getElementById('branchInput');
            const dropdownArrow = document.getElementById('dropdownArrow');
            const refreshButton = document.getElementById('refreshButton');
            const branchDropdown = document.getElementById('branchDropdown');
            
            if (branchInput) {
                branchInput.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    toggleDropdown();
                });
            }
            
            if (dropdownArrow) {
                dropdownArrow.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    toggleDropdown();
                });
            }
            
            if (refreshButton) {
                refreshButton.addEventListener('click', () => {
                    vscode.postMessage({ type: 'fetchBranches' });
                });
            }
            
            // Обработчики для опций веток
            document.querySelectorAll('.branch-option').forEach(option => {
                option.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const branch = option.dataset.branch;
                    document.getElementById('branchInput').value = branch;
                    document.getElementById('branchDropdown').classList.remove('show');
                    document.getElementById('dropdownArrow').innerHTML = '<span class="codicon codicon-chevron-down" style="vertical-align: text-bottom;"></span>';
                    vscode.postMessage({ type: 'selectBranch', branch });
                });
            });
            
            // Закрытие dropdown при клике вне его
            document.addEventListener('click', (e) => {
                const dropdown = document.getElementById('branchDropdown');
                const input = document.getElementById('branchInput');
                const arrow = document.getElementById('dropdownArrow');
                
                if (!input.contains(e.target) && !dropdown.contains(e.target)) {
                    dropdown.classList.remove('show');
                    arrow.innerHTML = '<span class="codicon codicon-chevron-down" style="vertical-align: text-bottom;"></span>';
                }
            });
            
            // Остальные обработчики
            const filtersTitle = document.getElementById('filtersTitle');
            if (filtersTitle) {
                filtersTitle.addEventListener('click', () => {
                    const content = document.getElementById('filtersContent');
                    content.style.display = content.style.display === 'none' ? 'block' : 'none';
                });
            }
            
            const filesTitle = document.getElementById('filesTitle');
            if (filesTitle) {
                filesTitle.addEventListener('click', () => {
                    const content = document.getElementById('filesContent');
                    content.style.display = content.style.display === 'none' ? 'block' : 'none';
                });
            }
            
            document.querySelectorAll('.filter-item').forEach(filterItem => {
                filterItem.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const checkbox = filterItem.querySelector('.filter-checkbox');
                    const status = checkbox.dataset.status;
                    const isChecked = checkbox.classList.contains('codicon-check');
                    
                    if (isChecked) {
                        checkbox.classList.remove('codicon-check');
                        checkbox.classList.add('codicon-circle-outline');
                    } else {
                        checkbox.classList.remove('codicon-circle-outline');
                        checkbox.classList.add('codicon-check');
                    }
                    
                    vscode.postMessage({ 
                        type: 'toggleStatusFilter', 
                        status: status 
                    });
                });
            });
            
            const patchButton = document.getElementById('patchButton');
            if (patchButton) {
                patchButton.addEventListener('click', () => {
                    vscode.postMessage({ type: 'patchSelectedFiles' });
                });
            }
        }
        
        function toggleDropdown() {
            const dropdown = document.getElementById('branchDropdown');
            const arrow = document.getElementById('dropdownArrow');
            
            if (!dropdown || !arrow) {
                return;
            }
            
            const isOpen = dropdown.classList.contains('show');
            
            if (isOpen) {
                dropdown.classList.remove('show');
                arrow.innerHTML = '<span class="codicon codicon-chevron-down" style="vertical-align: text-bottom;"></span>';
            } else {
                dropdown.classList.add('show');
                arrow.innerHTML = '<span class="codicon codicon-chevron-up" style="vertical-align: text-bottom;"></span>';
            }
        }
        
        // Инициализация при загрузке DOM
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initializeEventListeners);
        } else {
            initializeEventListeners();
        }
        
        // Обработка сообщений от расширения
        window.addEventListener('message', event => {
            const message = event.data;
            if (message.type === 'updateData') {
                updateUI(message.data);
            }
        });
        
        function updateUI(data) {
            // Обновляем ветку
            if (data.currentBranch) {
                document.getElementById('branchInput').value = data.currentBranch;
            }
            
            // Обновляем состояние фильтров
            if (data.statusFilters) {
                document.querySelectorAll('.filter-checkbox').forEach(checkbox => {
                    const status = checkbox.dataset.status;
                    if (data.statusFilters.includes(status)) {
                        checkbox.classList.remove('codicon-circle-outline');
                        checkbox.classList.add('codicon-check');
                    } else {
                        checkbox.classList.remove('codicon-check');
                        checkbox.classList.add('codicon-circle-outline');
                    }
                });
                
                // Переустанавливаем обработчики для фильтров
                document.querySelectorAll('.filter-item').forEach(filterItem => {
                    // Удаляем старые обработчики
                    filterItem.replaceWith(filterItem.cloneNode(true));
                });
                
                // Добавляем новые обработчики
                document.querySelectorAll('.filter-item').forEach(filterItem => {
                    filterItem.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const checkbox = filterItem.querySelector('.filter-checkbox');
                        const status = checkbox.dataset.status;
                        const isChecked = checkbox.classList.contains('codicon-check');
                        
                        if (isChecked) {
                            checkbox.classList.remove('codicon-check');
                            checkbox.classList.add('codicon-circle-outline');
                        } else {
                            checkbox.classList.remove('codicon-circle-outline');
                            checkbox.classList.add('codicon-check');
                        }
                        
                        vscode.postMessage({ 
                            type: 'toggleStatusFilter', 
                            status: status 
                        });
                    });
                });
            }
            
            // Обновляем список веток в dropdown
            if (data.availableBranches) {
                const branchDropdown = document.getElementById('branchDropdown');
                branchDropdown.innerHTML = data.availableBranches.length > 0 ? 
                    data.availableBranches.map(branch => 
                        '<div class="branch-option" data-branch="' + branch + '">' + branch + '</div>'
                    ).join('') : 
                    '<div class="branch-option" style="color: var(--vscode-descriptionForeground);">Загрузка веток...</div>';
                
                // Переустанавливаем обработчики для новых опций веток
                document.querySelectorAll('.branch-option').forEach(option => {
                    option.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const branch = option.dataset.branch;
                        if (branch && branch !== 'Загрузка веток...') {
                            document.getElementById('branchInput').value = branch;
                            document.getElementById('branchDropdown').classList.remove('show');
                            document.getElementById('dropdownArrow').innerHTML = '<span class="codicon codicon-chevron-down" style="vertical-align: text-bottom;"></span>';
                            vscode.postMessage({ type: 'selectBranch', branch });
                        }
                    });
                });
            }
            
            // Обновляем файлы
            if (data.files) {
                document.getElementById('filesContent').innerHTML = renderFileTree(data.files, 0, data.selectedFiles);
            }
            
            // Обновляем кнопку патчинга
            const patchButton = document.getElementById('patchButton');
            if (patchButton) {
                patchButton.innerHTML = '<span class="codicon codicon-check" style="vertical-align: text-bottom; margin-right: 4px;"></span> Патчить выбранные (' + (data.selectedCount || 0) + ')';
                patchButton.disabled = data.selectedCount === 0;
            }
        }
        
        function renderFileTree(nodes, level = 0, selectedFiles = []) {
            if (!nodes || nodes.length === 0) {
                return '<div class="no-changes">Нет изменений</div>';
            }
            
            return nodes.map(node => {
                const indent = '  '.repeat(level);
                if (node.isDirectory) {
                    const hasChildren = node.children && node.children.length > 0;
                    const folderIcon = hasChildren ? 'codicon-folder-opened' : 'codicon-folder';
                    return '<div class="file-item directory" style="margin-left: ' + (level * 10) + 'px" data-node-name="' + node.name + '">' +
                           '<span class="codicon ' + folderIcon + '" style="vertical-align: text-bottom; margin-right: 4px;"></span>' +
                           '<span>' + node.name + '</span>' +
                           '</div>' +
                           (hasChildren ? renderFileTree(node.children, level + 1, selectedFiles) : '');
                } else {
                    const isSelected = selectedFiles && selectedFiles.includes(node.fullPath);
                    return '<div class="file-item ' + (isSelected ? 'selected' : '') + '" ' +
                           'style="margin-left: ' + (level * 10) + 'px" ' +
                           'data-file-path="' + node.fullPath + '">' +
                           '<span class="file-checkbox codicon ' + (isSelected ? 'codicon-check' : 'codicon-circle-outline') + '" ' +
                           'style="vertical-align: text-bottom; margin-right: 4px; cursor: pointer; color: var(--vscode-checkbox-foreground);"></span>' +
                           '<span class="file-status">' + statusToEmoji(node.status) + '</span>' +
                           '<span>' + node.name + '</span>' +
                           '</div>';
                }
            }).join('');
        }
        
        // Обработчики для файлов
        document.addEventListener('click', (e) => {
            const fileItem = e.target.closest('.file-item');
            if (fileItem && !fileItem.classList.contains('directory')) {
                e.preventDefault();
                e.stopPropagation();
                const filePath = fileItem.dataset.filePath;
                const checkbox = fileItem.querySelector('.file-checkbox');
                const isChecked = checkbox.classList.contains('codicon-check');
                
                if (isChecked) {
                    checkbox.classList.remove('codicon-check');
                    checkbox.classList.add('codicon-circle-outline');
                } else {
                    checkbox.classList.remove('codicon-circle-outline');
                    checkbox.classList.add('codicon-check');
                }
                
                vscode.postMessage({ 
                    type: 'toggleFileSelection', 
                    filePath 
                });
            }
        });
    </script>
</body>
</html>`;
  }

  private renderFileTree(nodes: FileNode[], level: number = 0): string {
    if (!nodes || nodes.length === 0) {
      return '<div class="no-changes">Нет изменений</div>';
    }
    
    return nodes.map(node => {
      if (node.isDirectory) {
        const hasChildren = node.children && node.children.length > 0;
        const folderIcon = hasChildren ? 'codicon-folder-opened' : 'codicon-folder';
        return `
          <div class="file-item directory" style="margin-left: ${level * 10}px" data-node-name="${node.name}">
            <span class="codicon ${folderIcon}" style="vertical-align: text-bottom; margin-right: 4px;"></span>
            <span>${node.name}</span>
          </div>
          ${hasChildren ? this.renderFileTree(node.children, level + 1) : ''}
        `;
      } else {
        const isSelected = this.selectedFiles.has(node.fullPath);
        const statusEmoji = statusToEmoji(node.status);
        return `
          <div class="file-item ${isSelected ? 'selected' : ''}" 
               style="margin-left: ${level * 10}px"
               data-file-path="${node.fullPath}">
            <span class="file-checkbox codicon ${isSelected ? 'codicon-check' : 'codicon-circle-outline'}" 
                  style="vertical-align: text-bottom; margin-right: 4px; cursor: pointer; color: var(--vscode-checkbox-foreground);"></span>
            <span class="file-status">${statusEmoji}</span>
            <span>${node.name}</span>
          </div>
        `;
      }
    }).join('');
  }
}

export function activate(context: vscode.ExtensionContext) {
  const webviewProvider = new GitPatchWebviewProvider();
  
  try {
    context.subscriptions.push(
      (vscode.window as any).registerWebviewViewProvider(
        GitPatchWebviewProvider.viewType,
        webviewProvider
      )
    );
  } catch (error) {
    console.error('Failed to register webview provider:', error);
    vscode.window.showErrorMessage('Failed to register webview provider: ' + error);
  }

  // Команда для обновления webview
  context.subscriptions.push(
    vscode.commands.registerCommand('gitPatchHelper.refreshWebview', () => {
      // Обновляем webview
    })
  );
}

export function deactivate() {} 