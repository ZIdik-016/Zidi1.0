const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const Module = require("node:module");

const normalizePath = (value) =>
  String(value).replaceAll("\\", "/").replace(/\/{2,}/g, "/").replace(/^\.\//, "");

class TFile {
  constructor(filePath) {
    this.path = normalizePath(filePath);
    const name = this.path.split("/").pop();
    this.extension = name.includes(".") ? name.split(".").pop() : "";
    this.basename = this.extension ? name.slice(0, -(this.extension.length + 1)) : name;
  }
}

class TFolder {
  constructor(folderPath) {
    this.path = normalizePath(folderPath);
  }
}

class FakeVault {
  constructor(name = "测试仓库") {
    this.name = name;
    this.files = new Map();
    this.folders = new Map();
  }

  getName() {
    return this.name;
  }

  getAbstractFileByPath(targetPath) {
    const normalized = normalizePath(targetPath);
    return this.files.get(normalized)?.file || this.folders.get(normalized) || null;
  }

  async createFolder(folderPath) {
    const normalized = normalizePath(folderPath);
    if (this.getAbstractFileByPath(normalized)) throw new Error(`Already exists: ${normalized}`);
    const folder = new TFolder(normalized);
    this.folders.set(normalized, folder);
    return folder;
  }

  async create(filePath, content) {
    const normalized = normalizePath(filePath);
    if (this.getAbstractFileByPath(normalized)) throw new Error(`Already exists: ${normalized}`);
    const file = new TFile(normalized);
    this.files.set(normalized, { file, content: String(content) });
    return file;
  }

  async read(file) {
    return this.files.get(file.path).content;
  }

  async modify(file, content) {
    this.files.get(file.path).content = String(content);
  }

  getMarkdownFiles() {
    return [...this.files.values()]
      .map((entry) => entry.file)
      .filter((file) => file.extension === "md");
  }
}

class FakePlugin {
  constructor(app) {
    this.app = app;
    this.savedData = null;
  }

  async loadData() {
    return this.savedData;
  }

  async saveData(data) {
    this.savedData = JSON.parse(JSON.stringify(data));
  }

  addStatusBarItem() {
    return { setText() {} };
  }

  addRibbonIcon() {}
  addCommand() {}
  addSettingTab() {}
}

class FakePluginSettingTab {
  constructor(app, plugin) {
    this.app = app;
    this.plugin = plugin;
  }
}

class FakeSetting {}
class Notice {}

const spawnCalls = [];
function fakeSpawn(binary, args, options) {
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
  };
  child.stdin = {
    end(prompt) {
      const outputIndex = args.indexOf("-o");
      const outputPath = args[outputIndex + 1];
      spawnCalls.push({ binary, args: [...args], options, prompt });
      process.nextTick(() => {
        fs.writeFileSync(
          outputPath,
          "<REPORT>测试报告</REPORT><PROFILE></PROFILE><REMINDERS></REMINDERS>",
          "utf8"
        );
        child.emit("close", 0);
      });
    },
  };
  return child;
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "obsidian") {
    return {
      Plugin: FakePlugin,
      PluginSettingTab: FakePluginSettingTab,
      Setting: FakeSetting,
      Notice,
      TFile,
      normalizePath,
    };
  }
  if (request === "child_process") return { spawn: fakeSpawn };
  return originalLoad.call(this, request, parent, isMain);
};

const PluginClass = require("../src/main.js");
Module._load = originalLoad;

function parseFrontmatter(raw) {
  const match = raw.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};
  const result = {};
  for (const line of match[1].split("\n")) {
    const item = line.match(/^([A-Za-z0-9_-]+):\s*["']?([^\n"']*)/);
    if (item) result[item[1]] = item[2].trim();
  }
  return result;
}

function makeApp(name = "测试仓库") {
  const vault = new FakeVault(name);
  const workspace = {
    activeFile: null,
    openedFile: null,
    getActiveFile() {
      return this.activeFile;
    },
    getLeaf() {
      return {
        openFile: async (file) => {
          workspace.openedFile = file;
          workspace.activeFile = file;
        },
      };
    },
  };
  return {
    vault,
    workspace,
    metadataCache: {
      getFileCache(file) {
        const raw = vault.files.get(file.path)?.content || "";
        return { frontmatter: parseFrontmatter(raw) };
      },
    },
  };
}

async function createPlugin(name) {
  const app = makeApp(name);
  const plugin = new PluginClass(app);
  await plugin.onload();
  return { app, plugin };
}

function count(text, pattern) {
  return text.split(pattern).length - 1;
}

async function run() {
  assert.equal(typeof PluginClass, "function", "插件必须导出一个类");

  {
    const { plugin } = await createPlugin();
    const date = new Date(2026, 7, 13, 12);
    const rendered = plugin.renderDailyTemplate(plugin.buildDailyTemplate(), date);
    assert.match(rendered, /date: 2026-08-13/);
    assert.match(rendered, /- Q3/);
    assert.doesNotMatch(rendered, /\{\{date:/);
    const legacy = plugin.renderDailyTemplate("date:\n  - Q季度\n", date);
    assert.equal(legacy, "date: 2026-08-13\n  - Q3");
    assert.equal(plugin.normalizeClipDate(new Date(2026, 7, 12, 12)), "2026-08-12");
  }

  {
    const { app, plugin } = await createPlugin("隐私测试仓库");
    await plugin.ensureFolder("模板");
    await app.vault.create("模板/日记模板.md", "保留我的模板");
    await plugin.initializeWorkflow();
    const template = app.vault.getAbstractFileByPath("模板/日记模板.md");
    assert.equal(await app.vault.read(template), "保留我的模板", "初始化不能覆盖旧模板");
    assert.ok(app.vault.getAbstractFileByPath("内容/日记"));
    assert.ok(app.vault.getAbstractFileByPath("内容/周复盘"));
    assert.ok(app.vault.getAbstractFileByPath("内容/网页收集箱"));
    const clipFile = app.vault.getAbstractFileByPath("配置/Web Clipper/网页收集-精简版.json");
    const clipTemplate = JSON.parse(await app.vault.read(clipFile));
    assert.equal(clipTemplate.vault, "隐私测试仓库");
    assert.equal(clipTemplate.path, "内容/网页收集箱");
    assert.deepEqual(
      clipTemplate.properties.map((item) => item.name),
      ["source", "clipped", "status"]
    );
  }

  {
    const { app, plugin } = await createPlugin();
    await plugin.openTodayNote();
    const today = plugin.formatDate(new Date());
    const file = app.vault.getAbstractFileByPath(`内容/日记/${today}.md`);
    assert.ok(file instanceof TFile, "应创建 YYYY-MM-DD 日记");
    const content = await app.vault.read(file);
    assert.match(content, new RegExp(`date: ${today}`));
    assert.match(content, /## 工作与项目/);
    assert.match(content, /## 学习与积累/);
    assert.match(content, /## 🌅 晨间习惯/);
    assert.match(content, /## 🌙 晚间习惯/);
  }

  {
    const { app, plugin } = await createPlugin();
    await plugin.ensureFolder("内容/日记");
    const file = await app.vault.create(
      "内容/日记/2026-08-13.md",
      `# 日记\n\n原始内容\n\n${plugin.buildFeedbackBlock()}\n`
    );
    await plugin.writeDailyReport(file, "第一次报告");
    await plugin.writeDailyReport(file, "第二次报告");
    const content = await app.vault.read(file);
    assert.equal(count(content, "<!-- AI-REVIEW:START -->"), 1, "今日回顾不能重复");
    assert.equal(count(content, "<!-- AI-FEEDBACK:START -->"), 1, "反馈框不能重复");
    assert.match(content, /第二次报告/);
    assert.doesNotMatch(content, /第一次报告/);
    assert.match(content, /原始内容/, "不能删除用户原文");
  }

  {
    const { app, plugin } = await createPlugin();
    const weekly = await plugin.writeWeeklyReport("2026-08-07", "2026-08-13", "周报一");
    await plugin.writeWeeklyReport("2026-08-07", "2026-08-13", "周报二");
    const content = await app.vault.read(weekly);
    assert.equal(count(content, "<!-- AI-WEEKLY-REVIEW:START -->"), 1);
    assert.match(content, /周报二/);
    assert.doesNotMatch(content, /周报一/);
    await plugin.writeProfile("# AI 复盘画像\n\n稳定目标");
    const profile = app.vault.getAbstractFileByPath("内容/AI复盘画像.md");
    assert.match(await app.vault.read(profile), /稳定目标/);
  }

  {
    const { app, plugin } = await createPlugin();
    await plugin.ensureFolder("内容/网页收集箱");
    await app.vault.create(
      "内容/网页收集箱/本周收藏.md",
      `---\nsource: https://example.com/a\nclipped: 2026-08-12\nstatus: 待筛选\n---\n\n## 为什么保存\n\n与当前技能训练有关\n\n## 内容\n\n绝对不能进入周复盘的网页正文 SECRET_BODY\n`
    );
    await app.vault.create(
      "内容/网页收集箱/过期收藏.md",
      `---\nsource: https://example.com/old\nclipped: 2026-07-01\nstatus: 待筛选\n---\n\n## 为什么保存\n\n过期内容\n`
    );
    const bundle = await plugin.buildWeeklyWebClipBundle("2026-08-07", "2026-08-13");
    assert.match(bundle, /本周收藏/);
    assert.match(bundle, /与当前技能训练有关/);
    assert.match(bundle, /https:\/\/example.com\/a/);
    assert.doesNotMatch(bundle, /SECRET_BODY/, "不应把网页正文发送给周复盘");
    assert.doesNotMatch(bundle, /过期收藏/);

    await app.vault.create(
      "内容/网页收集箱/更新收藏.md",
      `---\nsource: https://example.com/new\nclipped: 2026-08-13\nstatus: 待筛选\n---\n\n## 为什么保存\n\n更近的收藏\n`
    );
    plugin.settings.maxWebClips = 1;
    const latestOnly = await plugin.buildWeeklyWebClipBundle("2026-08-07", "2026-08-13");
    assert.match(latestOnly, /更新收藏/, "达到上限时应优先保留最新收藏");
    assert.doesNotMatch(latestOnly, /本周收藏/);
  }

  {
    const { app, plugin } = await createPlugin();
    await plugin.writeReminders("2026-08-13", "- 提醒一\n- 提醒二\n- 提醒三");
    const reminder = app.vault.getAbstractFileByPath("内容/AI提醒.md");
    const content = await app.vault.read(reminder);
    assert.match(content, /提醒一/);
    assert.match(content, /提醒二/);
    assert.doesNotMatch(content, /提醒三/);
  }

  {
    const { plugin } = await createPlugin();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zidi-plugin-test-"));
    const dailyOutput = path.join(tempRoot, "daily.md");
    await plugin.runCodex("日复盘测试", dailyOutput, tempRoot, {
      search: false,
      model: "gpt-5.6-luna",
      effort: "low",
    });
    const dailyCall = spawnCalls.at(-1);
    assert.equal(dailyCall.args.includes("--search"), false);
    assert.ok(dailyCall.args.includes("--ephemeral"));
    assert.ok(dailyCall.args.includes("--ignore-user-config"));
    assert.ok(dailyCall.args.includes("--ignore-rules"));
    assert.ok(dailyCall.args.includes("read-only"));
    assert.ok(dailyCall.args.includes("gpt-5.6-luna"));
    assert.ok(dailyCall.args.includes("model_reasoning_effort=low"));

    const weeklyOutput = path.join(tempRoot, "weekly.md");
    await plugin.runCodex("周复盘测试", weeklyOutput, tempRoot, {
      search: true,
      model: "gpt-5.6-terra",
      effort: "medium",
    });
    const weeklyCall = spawnCalls.at(-1);
    assert.ok(weeklyCall.args.includes("--search"));
    assert.ok(weeklyCall.args.includes("gpt-5.6-terra"));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  console.log("10 groups passed: initialization, templates, writes, privacy, Web Clipper, CLI.");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
