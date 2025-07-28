"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = __importStar(require("vscode"));
const child_process_1 = require("child_process");
function statusToEmoji(status) {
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
class GitPatchTreeProvider {
    getTreeItem(element) {
        return element;
    }
    getChildren(element) {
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
function activate(context) {
    // Регистрируем TreeDataProvider для панели
    const treeProvider = new GitPatchTreeProvider();
    context.subscriptions.push(vscode.window.registerTreeDataProvider('git-patch-helper-view', treeProvider));
    let disposable = vscode.commands.registerCommand('gitPatchHelper.patchFilesFromBranch', () => __awaiter(this, void 0, void 0, function* () {
        var _a;
        // 1. Запросить у пользователя ветку-источник
        const branch = yield vscode.window.showInputBox({ prompt: 'Введите ветку-источник', value: 'dev' });
        if (!branch) {
            return;
        }
        const workspacePath = (_a = vscode.workspace.workspaceFolders) === null || _a === void 0 ? void 0 : _a[0].uri.fsPath;
        if (!workspacePath) {
            vscode.window.showErrorMessage('Не открыт workspace с git-репозиторием!');
            return;
        }
        // 2. Получить список отличающихся файлов
        (0, child_process_1.exec)(`git diff --name-status ${branch}`, { cwd: workspacePath }, (err, stdout) => {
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
            vscode.window.showQuickPick(files, { canPickMany: true, placeHolder: 'Выберите файлы для патча' }).then((selected) => __awaiter(this, void 0, void 0, function* () {
                if (!selected || selected.length === 0)
                    return;
                const terminal = vscode.window.createTerminal('Git Patch Helper');
                terminal.show();
                selected.forEach(file => {
                    const filePath = file.filePath;
                    const status = file.label.split(' ')[0]; // Получаем эмодзи статуса
                    // Определяем команду в зависимости от статуса
                    let command;
                    if (status === '🔴') { // A - файл удалён в ветке-источнике, нужно удалить локально
                        command = `git rm "${filePath}"`;
                    }
                    else if (status === '🟢') { // D - файл удалён локально, нужно восстановить
                        command = `git checkout ${branch} -- "${filePath}"`;
                    }
                    else { // M, R, C, U - обычные изменения
                        command = `git checkout ${branch} -- "${filePath}"`;
                    }
                    terminal.sendText(command);
                });
            }));
        });
    }));
    context.subscriptions.push(disposable);
}
function deactivate() { }
