import * as vscode from 'vscode';
import { exec } from 'child_process';

function statusToEmoji(status: string): string {
  switch (status) {
    case 'A': return '🔴 Удалён';
    case 'M': return '🟡 Изменён';
    case 'D': return '🟢 Добавлен';
    case 'R': return '🔵 Переименован';
    case 'C': return '🟣 Скопирован';
    case 'U': return '⚪ Обновлён';
    default: return status;
  }
}

class GitPatchTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: vscode.TreeItem): Thenable<vscode.TreeItem[]> {
    if (element) {
      return Promise.resolve([]);
    }

    const patchItem = new vscode.TreeItem('🚀 Перенести изменения из ветки');
    patchItem.command = {
      command: 'gitPatchHelper.patchFilesFromBranch',
      title: 'Git Patch Helper: Перенести изменения из ветки'
    };
    patchItem.tooltip = 'Выберите файлы для патчинга из другой ветки';

    return Promise.resolve([patchItem]);
  }
}

export function activate(context: vscode.ExtensionContext) {
  // Регистрируем TreeDataProvider для панели
  const treeProvider = new GitPatchTreeProvider();
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('git-patch-helper-view', treeProvider)
  );

  let disposable = vscode.commands.registerCommand('gitPatchHelper.patchFilesFromBranch', async () => {
    // 1. Запросить у пользователя ветку-источник
    const branch = await vscode.window.showInputBox({ prompt: 'Введите ветку-источник', value: 'dev' });
    if (!branch) { return; }

    const workspacePath = vscode.workspace.workspaceFolders?.[0].uri.fsPath;
    if (!workspacePath) {
      vscode.window.showErrorMessage('Не открыт workspace с git-репозиторием!');
      return;
    }

    // 2. Получить список отличающихся файлов
    exec(`git diff --name-status ${branch}`, { cwd: workspacePath }, (err, stdout) => {
      if (err) { 
        vscode.window.showErrorMessage('Ошибка git diff: ' + err.message); 
        return; 
      }
      const files = stdout.split('\n').filter(Boolean).map(line => {
        const [status, ...rest] = line.split('\t');
        const file = rest.join('\t');
        return { label: `${statusToEmoji(status)} ${file}`, filePath: file };
      });
      if (files.length === 0) {
        vscode.window.showInformationMessage('Нет отличий между ветками');
        return;
      }
      // 3. Показать QuickPick для выбора файлов
      vscode.window.showQuickPick(files, { canPickMany: true, placeHolder: 'Выберите файлы для патча' }).then(async selected => {
        if (!selected || selected.length === 0) return;
        const terminal = vscode.window.createTerminal('Git Patch Helper');
        terminal.show();
        
        selected.forEach(file => {
          const filePath = file.filePath;
          const status = file.label.split(' ')[0]; // Получаем эмодзи статуса
          
          // Определяем команду в зависимости от статуса
          let command: string;
          if (status === '🔴') { // A - файл удалён в ветке-источнике, нужно удалить локально
            command = `git rm "${filePath}"`;
          } else if (status === '🟢') { // D - файл удалён локально, нужно восстановить
            command = `git checkout ${branch} -- "${filePath}"`;
          } else { // M, R, C, U - обычные изменения
            command = `git checkout ${branch} -- "${filePath}"`;
          }
          
          terminal.sendText(command);
        });
      });
    });
  });

  context.subscriptions.push(disposable);
}

export function deactivate() {} 