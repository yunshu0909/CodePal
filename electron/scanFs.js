/**
 * 用量扫描用的文件接口：和 fs/promises 同样的用法，底下是同步读
 *
 * 扫描跑在单独的子进程里（usageScanWorker / dshUsageWorker），没有界面可卡。
 * 异步读每次都要等线程池一个来回，机器忙的时候大半时间花在排队上：
 * 一万多个会话文件光列一遍就要几秒，同步列不到 0.2 秒。
 *
 * @module electron/scanFs
 */
const fs = require('fs')

module.exports = {
  readdir: async (dir, options) => fs.readdirSync(dir, options),
  stat: async (file) => fs.statSync(file),
}
