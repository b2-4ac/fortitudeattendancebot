import 'dotenv/config';
import { randomUUID } from 'node:crypto';

import { Bot, InlineKeyboard } from "grammy";
import { conversations, createConversation } from "@grammyjs/conversations"

import cron from "node-cron"

import {
    addMember,
    getIdByName,
    getMemberById,
    getAllMemberNames,
    getMemberRole,
    makeCommitteeMember 
} from "./database/member.js"
import { 
    applyLeave,
    cancelLeave,
    approveLeave,
    rejectLeave,
    markAbsent,
    getLeavesByBatchId,
    getLeaveByUserIdAndDate,
    getPendingLeaves,
    getAbsencesByName,
    getAbsencesByDate 
} from "./database/leaves.js"
import {
    getAllCurrentInactivity,
    getInactivityByName
} from "./database/inactivity.js"
import { getOffDays } from "./database/offDays.js"
import { MemberNotFoundError } from './errortypes.js'

const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN;
const fortitudeCommChatId = process.env.FORTITUDE_COMM_CHAT_ID;
const fortitudeCommAttendanceMessageThreadId = process.env.FORTITUDE_COMM_ATTENDANCE_MESSAGE_THREAD_ID;

const bot = new Bot(telegramBotToken);
bot.use(conversations())

const datePattern = String.raw`(?:0[1-9]|[12][0-9]|3[01])-(?:0[1-9]|1[0-2])-\d{4}`;
const dateRegex = new RegExp(`^${datePattern}$`);
const datePeriodRegex = new RegExp(`^(${datePattern})\\s+to\\s+(${datePattern})$`)
const approveRegex = /^approve\s+(\d+)$/;
const rejectRegex = /^reject\s+(\d+)$/;

// ==================== Helper Methods ====================

async function isValidUser(id) {
    try {
        var userDetails = await getMemberById(id);
    } catch (err) {
        if (err instanceof MemberNotFoundError) {
            return false;
        } else {
            throw new Error(err.message);
        }
    }

    return true;
}

async function isAuthorisedUser(id) {
    try {
        var isValid = await isValidUser(id);
        if (!isValid) {
            return false;
        }
        var userRole = await getMemberRole(id);
        if (userRole == 'MEMBER') {
            return false;
        }
        return true;
    } catch (err) {
        throw new Error(err.message);
    }
}

async function sendToComm(message) {
    await bot.api.sendMessage(
            fortitudeCommChatId,
            message,
            { message_thread_id: fortitudeCommAttendanceMessageThreadId,
                    parse_mode: 'HTML'});
}

// dd-mm-yyyy to yyyy-mm-dd
function convertToEnCa(ddmmyyyyString) {
    const [day, month, year] = ddmmyyyyString.split("-");
    const enCaString = year + "-" + month + "-" + day;
    return enCaString;
}

// yyyy-mm-dd to dd-mm-yyyy
function convertToDMY(enCaDateString) {
    const [year, month, day] = enCaDateString.split("-");
    const ddmmyyyyString = day + "-" + month + "-" + year;
    return ddmmyyyyString;
}

// dd-mm-yyyy to JS Date Object
function parseDate(dateString) {
    const [day, month, year] = dateString.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));

    if (date.getUTCFullYear() != year
            || date.getUTCMonth() != month - 1
            || date.getUTCDate() != day) {
        return null;
    }
    return date;
}

// JS Date Object to dd-mm-yyyy
function formatDate(date) {
    return String(date.getUTCDate()).padStart(2, "0") + "-"
            + String(date.getUTCMonth() + 1).padStart(2, "0") + "-"
            + date.getUTCFullYear();
}

function getSaturdaysInPeriod(startDateString, endDateString) {
    const startDate = parseDate(startDateString);
    const endDate = parseDate(endDateString);
    if (!startDate || !endDate || startDate > endDate) {
        return [];
    }

    const dates = [];
    const curr = new Date(startDate);
    while (curr <= endDate) {
        if (curr.getUTCDay() == 6) {
            dates.push(formatDate(curr));
        }
        curr.setUTCDate(curr.getUTCDate() + 1);
    }
    return dates;
}

function isSaturday(dateString) {
    const leaveDate = parseDate(dateString);
    return leaveDate != null && leaveDate.getUTCDay() == 6;
}

async function getTrainings() {
    const today = new Date();
    const currentYear = today.getFullYear();

    const offDays = await getOffDays();
    const offDaysSet = new Set(offDays.map((d) => d.date));

    let curr = new Date(currentYear, 0, 1);
    let trainingDates = []

    while (curr < today) {
        if (curr.getDay() == 6) {
            const yyyy = curr.getFullYear();
            const mm = String(curr.getMonth() + 1).padStart(2, '0');
            const dd = String(curr.getDate()).padStart(2, '0');
            const formattedDate = `${yyyy}-${mm}-${dd}`;

            if (!offDaysSet.has(formattedDate)) {
                trainingDates.push(formattedDate);
            }
        }
        curr.setDate(curr.getDate() + 1);
    }
    return trainingDates;
}

async function generateTrainingMessage(date) {
    console.log("(INFO) ", "Generating Training Message...");
    const leaves = await getAbsencesByDate(date);

    var approvedLeavesArray = [];
    var pendingLeavesArray = [];
    var rejectedLeavesArray = [];
    var cancelledLeavesArray = [];

    for (const leave of leaves) {
        if (leave.status == "APPROVED") {
            approvedLeavesArray.push(leave.name);
        } else if (leave.status == "PENDING") {
            pendingLeavesArray.push(leave.name);
        } else if (leave.status == "REJECTED") {
            rejectedLeavesArray.push(leave.name);
        } else if (leave.status == "CANCELLED") {
            cancelledLeavesArray.push(leave.name);
        } else {
            return "An error has occurred";
        }
    }

    var approvedLeavesString = `Approved Leaves (${approvedLeavesArray.length}):\n`
    for (const [ index, name ] of approvedLeavesArray.entries()) {
        approvedLeavesString += `${index + 1}. ${name}\n`;
    }
    var pendingLeavesString = `Pending Leaves (${pendingLeavesArray.length}):\n`
    for (const [ index, name ] of pendingLeavesArray.entries()) {
        pendingLeavesString += `${index + 1}. ${name}\n`;
    }
    var rejectedLeavesString = `Rejected Leaves (${rejectedLeavesArray.length}):\n`
    for (const [ index, name ] of rejectedLeavesArray.entries()) {
        rejectedLeavesString += `${index + 1}. ${name}\n`;
    }
    var cancelledLeavesString = `Cancelled Leaves (${cancelledLeavesArray.length}):\n`
    for (const [ index, name ] of cancelledLeavesArray.entries()) {
        cancelledLeavesString += `${index + 1}. ${name}\n`;
    }

    const inactives = (await getAllCurrentInactivity(date)).map((entry) => entry.name);
    let inactiveString = `Inactive Members (${inactives.length}):\n`
    for (const [ index, name ] of inactives.entries()) {
        inactiveString += `${index + 1}. ${name}\n`;
    }

    var allMembers = await getAllMemberNames();
    var nameOnlyList = allMembers.map((member) => member.name);
    var presentMembers = nameOnlyList.filter((name) => !approvedLeavesArray.includes(name) && !inactives.includes(name));
    var presentMembersString = `Present (${presentMembers.length}):\n`;
    for (const [index, name] of presentMembers.entries()) {
        presentMembersString += `${index + 1}. ${name}\n`;
    }

    var reportString = `<b> Attendance Report for ${date} </b>\n\n`
            + presentMembersString + "\n"
            + approvedLeavesString + "\n"
            + pendingLeavesString + "\n"
            + rejectedLeavesString + "\n"
            + cancelledLeavesString + "\n"
            + inactiveString + "\n";

    return reportString;
}

// ==================== Conversations ====================

async function applyLeaveConversation(conversation, ctx) {

    await ctx.reply("Please enter all dates in DD-MM-YYYY format\n\n"
            + "For single leave application, enter the date (e.g. 29-08-2026)\n\n"
            + "For leave application over a period, enter the start and end date, separated by \"to\" (e.g. 29-08-2026 to 15-09-2026)\n\n"
            + "Enter `exit` to terminate this transaction");

    let dates = [];
    while (true) {
        var dateCtx = await conversation.waitFor("message:text");
        var date = dateCtx.message.text;

        conversation.external(() => console.log("Date(s) Entered: ", date));

        if (date == "exit") {
            ctx.reply("Terminated");
            return;
        }

        if (dateRegex.test(date) && isSaturday(date)) {
            dates = [date];
            break;
        }

        if (datePeriodRegex.test(date)) {
            const matches = date.match(datePeriodRegex);
            dates = getSaturdaysInPeriod(matches[1], matches[2]);
            if (dates.length == 0) {
                await ctx.reply("The period is invalid or contains no Saturday trainings.");
                continue;
            } else {
                break;
            }
        }
        await ctx.reply("Invalid date entered. Please try again.");
    }

    await ctx.reply("Please state the reason for your absence\n\nEnter `exit` to terminate this transaction");
    var reasonCtx = await conversation.waitFor("message:text");
    var reason = reasonCtx.message.text;

    conversation.external(() => console.log("Reason Entered: ", reason));

    if (reason == "exit") {
        ctx.reply("Terminated");
        return;
    }

    const id = ctx.from.id;

    try {
        // Retrieve Applicant Name
        const member = await getMemberById(id);
        const name = member.name;

        // Apply Leave in Database
        const batchId = randomUUID();
        for (const leaveDate of dates) {
            await applyLeave(id, name, leaveDate, reason, batchId);
        }

        await ctx.reply("Your leave application has been sent for approval");

        // Notify Committee
        const isPeriod = dates.length > 1;
        const keyboard = new InlineKeyboard()
                .text(isPeriod ? "Approve all" : "Approve", `approve:${batchId}`)
                .text(isPeriod ? "Reject all" : "Reject", `reject:${batchId}`);
        await bot.api.sendMessage(fortitudeCommChatId,
                `<b>New Leave Application</b>\n`
                + `Name: ${name}\n`
                + `${isPeriod ? "Dates" : "Date"}: ${dates.join(", ")}\n`
                + `Reason: ${reason}`,
                { message_thread_id: fortitudeCommAttendanceMessageThreadId,
                        parse_mode: 'HTML',
                        reply_markup: keyboard}
        );
    } catch (err) {
        await ctx.reply(err.message);
    }
}
bot.use(createConversation(applyLeaveConversation));

async function viewPendingLeavesConversation(conversation, ctx) {
    const pendingLeaves = await conversation.external(() => getPendingLeaves());
    const batchesById = new Map();
    for (const leave of pendingLeaves) {
        const batch = batchesById.get(leave.batch_id) ?? [];
        batch.push(leave);
        batchesById.set(leave.batch_id, batch);
    }
    const pendingBatches = Array.from(
            batchesById,
            ([batchId, leaves]) => ({ batchId, leaves })
    );

    while (true) {
        var leaveList = "";
        if (pendingBatches.length == 0) {
            ctx.reply("There are no pending leave applications.")
            return;
        }
        for (const [index, batch] of pendingBatches.entries()) {
            const leave = batch.leaves[0];
            leaveList += `${index + 1}.\n`
                    + `Name: ${leave.name}\n`
                    + `Dates: ${batch.leaves.map((item) => item.date).join(", ")}\n`
                    + `Reason: ${leave.reason}\n`
        }
        await ctx.reply("Pending Leaves:\n\n"
                + leaveList
                + "\nEnter `approve <index>` to approve leaves\n"
                + "Enter `reject <index> to reject leaves\n"
                + "Enter `exit` to exit conversation.");

        var replyCtx = await conversation.waitFor("message:text");
        var reply = replyCtx.message.text;
        while (reply != "exit" && !reply.match(approveRegex) && !reply.match(rejectRegex)) {
            ctx.reply("Invalid input. Try again.");
            replyCtx = await conversation.waitFor("message:text");
            reply = replyCtx.message.text;
        }

        if (reply == "exit") {
            ctx.reply("Exiting Conversation");
            return;
        }

        try {
            const idx = parseInt(reply.match(approveRegex)?.[1] ?? reply.match(rejectRegex)[1]);
            const batch = pendingBatches[idx - 1];
            if (!batch) {
                await ctx.reply("Invalid index. Try again.");
                continue;
            }
            const leave = batch.leaves[0];
            const dates = batch.leaves.map((item) => item.date).join(", ");

            if (reply.match(approveRegex)) {
                await approveLeave(batch.batchId);
                await conversation.external(() => {
                    bot.api.sendMessage(leave.telegram_id, 
                        `Your leave application for ${dates} has been approved`)
                });
            } else {
                await rejectLeave(batch.batchId);
                await conversation.external(() => {
                    bot.api.sendMessage(leave.telegram_id, 
                        `Your leave application for ${dates} has been rejected`)
                });
            }
            pendingBatches.splice(idx - 1, 1);
        } catch (err) {
            ctx.reply(err.message);
            return;
        }
    }
}
bot.use(createConversation(viewPendingLeavesConversation));

async function cancelLeaveConversation(conversation, ctx) {
    await ctx.reply("Please indicate the date of leave to cancel in DD-MM-YYYY format: \n\n"
            + "Enter `exit` to terminate this transaction."
    );

    while (true) {
        var dateCtx = await conversation.waitFor("message:text");
        var date = dateCtx.message.text;

        if (date == "exit") {
            ctx.reply("Terminated");
            return;
        }

        if (dateRegex.test(date) && isSaturday(date)) {
            break;
        }
        await ctx.reply("Invalid date entered. Please try again.");
    }

    try {
        var userId = ctx.from.id;
        const leave = await getLeaveByUserIdAndDate(userId, date);
        await cancelLeave(leave.id);
        await ctx.reply("Leave Cancelled");

        var commNotif = `<b> New Cancelled Leave </b>\n`
                + `${leave.name} has cancelled their leave on ${leave.date}`

        await sendToComm(commNotif);
    } catch (err) {
        ctx.reply(err.message);
        return;
    }
}
bot.use(createConversation(cancelLeaveConversation));

async function markAbsentConversation(conversation, ctx) {
    await ctx.reply("Enter the name of the member to mark as absent: \n\n"
            + "Enter `exit` to terminate this conversation")

    var memberNamelist = await conversation.external(() => getAllMemberNames());
    memberNamelist = memberNamelist.map((m) => m.name);

    while (true) {
        var nameCtx = await conversation.waitFor("message:text");
        var name = nameCtx.message.text;

        if (name == "exit") {
            await ctx.reply("Terminated");
            return;
        }

        name = name.toUpperCase();
        if (!memberNamelist.includes(name)) {
            ctx.reply("Invalid Member. Try Again");
            continue;
        } else {
            break;
        }
    }

    await ctx.reply("Enter the date of training during which the member was missing in DD-MM-YYYY format: \n\n"
            + "Enter `exit` to terminate this conversation.")

    while (true) {
        var dateCtx = await conversation.waitFor("message:text");
        var date = dateCtx.message.text;

        if (date == "exit") {
            await ctx.reply("Terminated");
            return;
        }

        if (!dateRegex.test(date) || !isSaturday(date)) {
            await ctx.reply("Invalid Date Format");
            continue;
        } else {
            break;
        }
    }

    try {
        var userId = await getIdByName(name);
        await markAbsent(userId, name, date);
        await ctx.reply(`Marked ${name} as absent on ${date}`);
        await bot.api.sendMessage(userId,
                `You have missed training on ${date} without reason and are marked as absent`);
    } catch (err) {
        ctx.reply(err.message);
        return;
    }
}
bot.use(createConversation(markAbsentConversation));

async function viewUpcomingAttendanceConversation(conversation, ctx) {
    await ctx.reply("Enter the date of training: \n\n"
            + "Enter `exit` to terminate this conversation")

    while (true) {
        var dateCtx = await conversation.waitFor("message:text");
        var date = dateCtx.message.text;

        if (date == "exit") {
            await ctx.reply("Terminated");
            return;
        }

        if (!dateRegex.test(date) || !isSaturday(date)) {
            await ctx.reply("Invalid Date Format");
            continue;
        } else {
            break;
        }
    }

    try {
        var enCaDate = convertToEnCa(date);
        const report = await generateTrainingMessage(enCaDate);

        await ctx.reply(report, {parse_mode: "HTML"});
    } catch (err) {
        ctx.reply(err.message)
    }
}
bot.use(createConversation(viewUpcomingAttendanceConversation))

// ==================== Handle Button Callback ====================

bot.callbackQuery(/^approve:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const batchId = ctx.match[1];
    try {
        const leaves = await getLeavesByBatchId(batchId);
        if (leaves.length == 0 || leaves.every((leave) => leave.status != "PENDING")) {
            return;
        }
        const targetLeave = leaves[0];
        const dates = leaves.map((leave) => leave.date).sort((a, b) => parseDate(a) - parseDate(b));
        await approveLeave(batchId);
        await bot.api.sendMessage(targetLeave.telegram_id, `Your leave application for ${dates.join(", ")} has been approved`)
        await ctx.editMessageText(
            "<b>APPROVED</b>\n"
            + `Name: ${targetLeave.name}\n`
            + `Dates: ${dates.join(", ")}\n`
            + `Reason: ${targetLeave.reason}`,
            { reply_markup: undefined, parse_mode: 'HTML' }
        );
    } catch (err) {
        ctx.reply(err.message)
    }
})

bot.callbackQuery(/^reject:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const batchId = ctx.match[1];
    try {
        const leaves = await getLeavesByBatchId(batchId);
        if (leaves.length == 0 || leaves.every((leave) => leave.status != "PENDING")) {
            return;
        }
        const targetLeave = leaves[0];
        const dates = leaves.map((leave) => leave.date).sort((a, b) => parseDate(a) - parseDate(b));
        await rejectLeave(batchId);
        await bot.api.sendMessage(targetLeave.telegram_id, `Your leave application for ${dates.join(", ")} has been rejected`)
        await ctx.editMessageText(
            "<b>REJECTED</b>\n"
            + `Name: ${targetLeave.name}\n`
            + `Dates: ${dates.join(", ")}\n`
            + `Reason: ${targetLeave.reason}`,
            { reply_markup: undefined, parse_mode: 'HTML' }
        );
    } catch (err) {
        ctx.reply(err.message)
    }
})

// ==================== Scheduled Message ====================

cron.schedule("40 7 * * 6", async () => {
    let offDays = await getOffDays();
    let offDaysSet = new Set(offDays.map(d => d.date));
    let todayString = new Date().toISOString().split("T")[0]
    if (offDaysSet.has(todayString)) return;
    try {
        console.log("Time: ", new Date().toString());
        console.log("Starting Cron Job...");
        const today = new Date().toLocaleDateString("en-CA", {timeZone: "Asia/Singapore"});
        const dailyReport = await generateTrainingMessage(today);
        await bot.api.sendMessage(
                fortitudeCommChatId,
                dailyReport,
                { message_thread_id: fortitudeCommAttendanceMessageThreadId , parse_mode: 'HTML'});
    } catch (err) {
        console.log(err);
    }
})

// ==================== Command List ====================

bot.command("register", async (ctx) => {
    var name = ctx.from.first_name;
    var id = ctx.from.id;

    var targetParams = ctx.match;
    if (targetParams == "") {
        bot.api.sendMessage(id, "Incorrect Command Format.");
        return;
    }
    const [targetId, targetName] = targetParams.split(/\s(.+)/);

    var response;

    try {
        var isAuthorised = await isAuthorisedUser(name);
        if (!isAuthorised) {
            bot.api.sendMessage(id, "You do not have the permissions for this command");
            return;
        }
        await addMember(targetName, targetId);
        response = `Successfully added new member: ${targetName}`;
    } catch (err) {
        response = err.message
    }

    ctx.reply(response);
})

// bot.command("getrole", async (ctx) => {
//     var name = ctx.from.first_name;
//     var id = ctx.from.id;
//     try {
//         var response = await getMemberRole(name);
//     } catch (err) {
//         response = err.message;
//     }

//     ctx.reply(response);
// })

bot.command("setcomm", async (ctx) => {
    var name = ctx.from.first_name;
    var id = ctx.from.id;
    var targetName = ctx.match;

    var response;

    if (targetName == "") {
        ctx.reply("Incorrect Command Format");
        return;
    }

    try {
        var isAuthorised = await isAuthorisedUser(id);
        if (!isAuthorised) {
            ctx.reply("You do not have the permissions for this command");
            return;
        }

        var targetRole = await getMemberRole(targetName);
        if (targetRole == "COMMITTEE") {
            response = `${targetName} is already in the committee`;
        } else {
            await makeCommitteeMember(targetName);
            response = `${targetName} has been added into the committee`;
        }
    } catch (err) {
        response = err.message
    }

    ctx.reply(response);
})

bot.command("applyleave", async (ctx) => {
    console.log("Time: ", new Date().toString());
    console.log("(INFO) ", "Leave Application Called");
    var id = ctx.from.id;
    try {
        var isValid = await isValidUser(id);
        if (!isValid) {
            ctx.reply("You are not a registered user");
            return;
        }
    } catch (err) {
        ctx.reply(err.message);
        return;
    }
    await ctx.conversation.enter("applyLeaveConversation");
})

bot.command("cancelleave", async (ctx) => {
    console.log("Time: ", new Date().toString());
    console.log("(INFO) ", "Leave Cancellation Called");
    var id = ctx.from.id;
    try {
        var isValid = await isValidUser(id);
        if (!isValid) {
            ctx.reply("You are not a registered user");
            return;
        }
    } catch (err) {
        ctx.reply(err.message);
        return;
    }
    await ctx.conversation.enter("cancelLeaveConversation");
})

bot.command("markabsent", async (ctx) => {
    var id = ctx.from.id;
    try {
        var isAuthorised = await isAuthorisedUser(id);
        if (!isAuthorised) {
            ctx.reply("You do not have the permissions for this command");
            return;
        }
    } catch (err) {
        ctx.reply(err.message);
        return;
    }
    await ctx.conversation.enter("markAbsentConversation");
})

bot.command("viewpending", async (ctx) => {
    var id = ctx.from.id;
    try {
        var isAuthorised = await isAuthorisedUser(id);
        if (!isAuthorised) {
            ctx.reply("You do not have the permissions for this command");
            return;
        }
    } catch (err) {
        ctx.reply(err.message);
        return;
    }
    await ctx.conversation.enter("viewPendingLeavesConversation");
})

bot.command("viewreport", async (ctx) => {
    const today = new Date();
    const startDate = new Date(today.getFullYear(), 0, 1).toLocaleDateString("en-CA", {timeZone: "Asia/Singapore"});
    const endDate = today.toLocaleDateString("en-CA", {timeZone: "Asia/Singapore"});

    const trainingDays = await getTrainings();
    let memberList = await getAllMemberNames();

    var attendanceList = await Promise.all(memberList.map( async (m) => {
        const allAbsences = new Set((await getAbsencesByName(m.name, startDate, endDate)).map((entry) => entry.date));
        const allInactivity = await getInactivityByName(m.name);

        let daysAbsent = 0;
        for (const date of trainingDays) {
            if (allAbsences.has(date)) {
                daysAbsent++;
                continue;
            }

            for (const period of allInactivity) {
                if (date >= period.start && (date <= period.end || period.end === "ongoing")) {
                    daysAbsent++;
                    break;
                }
            }
        }

        const daysPresent = trainingDays.length - daysAbsent;
        return { name: m.name, present: daysPresent };
    }));

    attendanceList.sort((a, b) => b.present - a.present);

    var report = `<b>${today.getFullYear()} ATTENDANCE REPORT</b>\n\n`;

    for (const [index, member] of attendanceList.entries()) {
        report += `${index + 1}. ${member.name}: ${member.present}/${trainingDays.length} (${((member.present / trainingDays.length) * 100).toFixed(1)}%)\n`
    }

    ctx.reply(report, {parse_mode: 'HTML'});
})

bot.command("upcoming", async (ctx) => {
    var id = ctx.from.id;
    try {
        var isAuthorised = await isAuthorisedUser(id);
        if (!isAuthorised) {
            ctx.reply("You do not have the permissions for this command");
            return;
        }
    } catch (err) {
        ctx.reply(err.message);
        return;
    }
    await ctx.conversation.enter("viewUpcomingAttendanceConversation")

})

bot.catch((err) => {
    console.log(err);
})

console.log("Bot starting")
bot.start();
console.log("Bot started")
