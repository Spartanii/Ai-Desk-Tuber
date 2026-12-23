'use strict';

/**
 * Shared Radial Marking Menu tree builder & action dispatcher.
 * Zero hardcoded character IDs: uses dynamic `trayState.transform` and `aiMonitor` state.
 */

function buildRadialMenuTree(ctx) {
  const {
    trayState,
    aiMonitor,
    demoTourActive,
    petPrefs,
    openAtLogin,
    captureProtectionAvailable,
    hasLastNetworkReport,
  } = ctx;

  const hasTransform =
    Boolean(trayState.transform) &&
    typeof trayState.transform.target === 'string' &&
    trayState.transform.target.length > 0 &&
    typeof trayState.transform.label === 'string' &&
    trayState.transform.label.length > 0;

  const mon = aiMonitor ? aiMonitor.getSnapshot() : null;

  // Ring 1 -> 8 Compass Categories
  const poseChildren = [
    ...(hasTransform
      ? [
          {
            id: 'pose:transform',
            label: trayState.transform.label,
            shortLabel: trayState.transform.label.slice(0, 4),
            icon: trayState.transform.icon || '✨',
            accent: '#F472B6',
            kind: 'action',
          },
        ]
      : []),
    {
      id: 'pose:taskbar-lean',
      label: '半身趴任务栏',
      shortLabel: '趴任务栏',
      icon: '🛋️',
      accent: '#EC4899',
      kind: 'toggle',
      checked: Boolean(trayState.taskbarLean),
    },
    {
      id: 'pose:toggle-char-visible',
      label: trayState.characterVisible ? '隐藏角色立绘' : '显示角色立绘',
      shortLabel: trayState.characterVisible ? '隐藏角色' : '显示角色',
      icon: trayState.characterVisible ? '🙈' : '👁️',
      accent: '#C084FC',
      kind: 'toggle',
      checked: Boolean(trayState.characterVisible),
    },
    {
      id: 'pose:reset-bounds',
      label: '重置位置与大小',
      shortLabel: '重置位置',
      icon: '📍',
      accent: '#A78BFA',
      kind: 'action',
    },
  ];

  const aiTestChildren = [
    {
      id: 'test:tour',
      label: demoTourActive ? '停止一键轮播' : '一键轮播全部',
      shortLabel: demoTourActive ? '停止轮播' : '一键轮播',
      icon: demoTourActive ? '⏹️' : '▶️',
      accent: '#F472B6',
      kind: 'toggle',
      checked: Boolean(demoTourActive),
    },
    {
      id: 'test:thinking',
      label: '思考中',
      shortLabel: '思考中',
      icon: '💭',
      accent: '#C084FC',
      kind: 'action',
    },
    {
      id: 'test:reading',
      label: '查看文件',
      shortLabel: '查看文件',
      icon: '📄',
      accent: '#38BDF8',
      kind: 'action',
    },
    {
      id: 'test:working',
      label: '执行工作',
      shortLabel: '执行工作',
      icon: '💻',
      accent: '#34D399',
      kind: 'action',
    },
    {
      id: 'test:waiting_approval',
      label: '等待确认',
      shortLabel: '等待确认',
      icon: '⚡',
      accent: '#FBBF24',
      kind: 'action',
    },
    {
      id: 'test:done_waiting',
      label: '完成喝茶',
      shortLabel: '完成喝茶',
      icon: '☕',
      accent: '#F472B6',
      kind: 'action',
    },
    {
      id: 'test:error',
      label: '出错提醒',
      shortLabel: '出错提醒',
      icon: '❗',
      accent: '#F87171',
      kind: 'action',
    },
    {
      id: 'test:sleepy',
      label: '久置打盹',
      shortLabel: '久置打盹',
      icon: '💤',
      accent: '#818CF8',
      kind: 'action',
    },
    {
      id: 'test:idle',
      label: '恢复空闲',
      shortLabel: '恢复空闲',
      icon: '✨',
      accent: '#A78BFA',
      kind: 'action',
    },
  ];

  const aiResetChildren = [
    {
      id: 'ai:reset-5h',
      label: '重置所有 5h 水位',
      shortLabel: '重置 5h',
      icon: '⏱️',
      accent: '#38BDF8',
      kind: 'action',
    },
    {
      id: 'ai:reset-weekly',
      label: '重置所有周水位',
      shortLabel: '重置周度',
      icon: '📅',
      accent: '#818CF8',
      kind: 'action',
    },
  ];

  const aiChildren = [
    {
      id: 'ai:toggle-enabled',
      label: '启用 AI 状态联动',
      shortLabel: 'AI 联动',
      icon: '🔗',
      accent: '#A78BFA',
      kind: 'toggle',
      checked: Boolean(mon && mon.enabled),
      disabled: !aiMonitor,
    },
    {
      id: 'ai:toggle-bottles',
      label: '显示悬浮用量水瓶',
      shortLabel: '用量水瓶',
      icon: '🧪',
      accent: '#818CF8',
      kind: 'toggle',
      checked: Boolean(mon && mon.bottlesVisible),
      disabled: !aiMonitor,
    },
    {
      id: 'ai:refresh-quotas',
      label: '立即刷新所有配额',
      shortLabel: '刷新配额',
      icon: '🔄',
      accent: '#38BDF8',
      kind: 'action',
      disabled: !aiMonitor,
    },
    {
      id: 'ai:rotate-token',
      label: '轮换本地监控令牌',
      shortLabel: '轮换令牌',
      icon: '🔐',
      accent: '#FB7185',
      kind: 'action',
      disabled: !aiMonitor,
    },
    {
      id: 'submenu:ai-test',
      label: demoTourActive ? '测试状态 (轮播中)' : '测试状态与动作',
      shortLabel: '测试状态',
      icon: '🎬',
      accent: '#E879F9',
      kind: 'submenu',
      disabled: !aiMonitor,
      children: aiTestChildren,
    },
    {
      id: 'submenu:ai-reset',
      label: '重置配额水位',
      shortLabel: '重置水位',
      icon: '♻️',
      accent: '#60A5FA',
      kind: 'submenu',
      disabled: !aiMonitor,
      children: aiResetChildren,
    },
  ];

  const toolChildren = [
    {
      id: 'tool:screenshot',
      label: '区域截图到剪贴板',
      shortLabel: '区域截图',
      icon: '📸',
      accent: '#38BDF8',
      kind: 'action',
    },
    {
      id: 'tool:network-check',
      label: '网络与 IP 纯净度体检',
      shortLabel: '网络体检',
      icon: '🌐',
      accent: '#22D3EE',
      kind: 'action',
    },
    {
      id: 'tool:copy-net-report',
      label: hasLastNetworkReport ? '复制上次体检报告' : '复制体检报告 (需先体检)',
      shortLabel: '复制报告',
      icon: '📋',
      accent: '#7DD3FC',
      kind: 'action',
      disabled: !hasLastNetworkReport,
    },
  ];

  const launchChildren = [
    {
      id: 'launch:agy',
      label: '启动 Antigravity',
      shortLabel: 'Antigravity',
      icon: '✨',
      accent: '#34D399',
      kind: 'action',
    },
    {
      id: 'launch:gemini-cli',
      label: '打开 Gemini CLI 终端',
      shortLabel: 'Gemini CLI',
      icon: '💻',
      accent: '#10B981',
      kind: 'action',
    },
    {
      id: 'launch:project-dir',
      label: '打开项目目录',
      shortLabel: '项目目录',
      icon: '📂',
      accent: '#6EE7B7',
      kind: 'action',
    },
    {
      id: 'launch:pet-dir',
      label: '打开桌宠所在目录',
      shortLabel: '桌宠目录',
      icon: '🗂️',
      accent: '#A7F3D0',
      kind: 'action',
    },
  ];

  const sysChildren = [
    {
      id: 'sys:auto-start',
      label: '开机自动启动',
      shortLabel: '开机自启',
      icon: '🔁',
      accent: '#94A3B8',
      kind: 'toggle',
      checked: Boolean(openAtLogin),
    },
    {
      id: 'sys:reload',
      label: '重载桌宠渲染',
      shortLabel: '重载桌宠',
      icon: '🔃',
      accent: '#CBD5E1',
      kind: 'action',
    },
    {
      id: 'sys:hide-window',
      label: '隐藏桌宠至托盘',
      shortLabel: '隐藏至托盘',
      icon: '🫥',
      accent: '#94A3B8',
      kind: 'action',
    },
    {
      id: 'sys:quit',
      label: '召回并关闭桌宠 (需停留确认)',
      shortLabel: '退出桌宠',
      icon: '🚪',
      accent: '#F87171',
      kind: 'action',
      danger: true,
    },
  ];

  const guardChildren = [
    {
      id: 'guard:hydration',
      label: '45 分钟护眼喝水提醒',
      shortLabel: '喝水提醒',
      icon: '☕',
      accent: '#FBBF24',
      kind: 'toggle',
      checked: Boolean(petPrefs && petPrefs.hydrationReminderEnabled),
    },
    {
      id: 'guard:sys-load',
      label: '内存 / CPU 过高提醒',
      shortLabel: '资源守护',
      icon: '🛡️',
      accent: '#F59E0B',
      kind: 'toggle',
      checked: Boolean(petPrefs && petPrefs.systemGuardEnabled),
    },
  ];

  const winChildren = [
    {
      id: 'win:always-on-top',
      label: '窗口始终置顶',
      shortLabel: '始终置顶',
      icon: '📌',
      accent: '#60A5FA',
      kind: 'toggle',
      checked: Boolean(trayState.alwaysOnTop),
    },
    {
      id: 'win:click-through',
      label: '鼠标穿透 (Ctrl+左键解锁)',
      shortLabel: '鼠标穿透',
      icon: '🖱️',
      accent: '#38BDF8',
      kind: 'toggle',
      checked: Boolean(trayState.clickThroughLocked),
    },
    ...(captureProtectionAvailable
      ? [
          {
            id: 'win:capture-protect',
            label: '录屏 / 共享时隐藏桌宠',
            shortLabel: '录屏隐藏',
            icon: '🙈',
            accent: '#93C5FD',
            kind: 'toggle',
            checked: Boolean(trayState.captureProtected),
          },
        ]
      : []),
  ];

  const mediaChildren = [
    {
      id: 'media:webcam',
      label: '摄像头面捕追踪',
      shortLabel: '摄像头面捕',
      icon: '📷',
      accent: '#FB7185',
      kind: 'toggle',
      checked: Boolean(trayState.webcamActive),
    },
    {
      id: 'media:calibrate',
      label: '校准面捕直视',
      shortLabel: '校准直视',
      icon: '🎯',
      accent: '#FDA4AF',
      kind: 'action',
      disabled: !trayState.webcamActive,
    },
    {
      id: 'media:audio',
      label: '麦克风口型同步',
      shortLabel: '麦克风口型',
      icon: '🎙️',
      accent: '#F472B6',
      kind: 'toggle',
      checked: Boolean(trayState.audioActive),
    },
  ];

  return [
    {
      id: 'cat:pose',
      slot: 'N',
      label: '姿态与动作',
      shortLabel: '姿态',
      icon: '🎭',
      accent: '#F472B6',
      kind: 'submenu',
      children: poseChildren,
    },
    {
      id: 'cat:ai',
      slot: 'NE',
      label: 'AI 状态与水瓶',
      shortLabel: 'AI 状态',
      icon: '🤖',
      accent: '#A78BFA',
      kind: 'submenu',
      children: aiChildren,
    },
    {
      id: 'cat:tools',
      slot: 'E',
      label: '实用工具',
      shortLabel: '工具',
      icon: '🧰',
      accent: '#38BDF8',
      kind: 'submenu',
      children: toolChildren,
    },
    {
      id: 'cat:launch',
      slot: 'SE',
      label: '快捷启动',
      shortLabel: '快捷启动',
      icon: '🚀',
      accent: '#34D399',
      kind: 'submenu',
      children: launchChildren,
    },
    {
      id: 'cat:system',
      slot: 'S',
      label: '系统与电源',
      shortLabel: '系统',
      icon: '⚙️',
      accent: '#94A3B8',
      kind: 'submenu',
      children: sysChildren,
    },
    {
      id: 'cat:guard',
      slot: 'SW',
      label: '实用小守护',
      shortLabel: '守护',
      icon: '🛡️',
      accent: '#FBBF24',
      kind: 'submenu',
      children: guardChildren,
    },
    {
      id: 'cat:window',
      slot: 'W',
      label: '窗口控制',
      shortLabel: '窗口',
      icon: '🪟',
      accent: '#60A5FA',
      kind: 'submenu',
      children: winChildren,
    },
    {
      id: 'cat:media',
      slot: 'NW',
      label: '面捕与音频',
      shortLabel: '面捕/音频',
      icon: '🎥',
      accent: '#FB7185',
      kind: 'submenu',
      children: mediaChildren,
    },
  ];
}

module.exports = {
  buildRadialMenuTree,
};
