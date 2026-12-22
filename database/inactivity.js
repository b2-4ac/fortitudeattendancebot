import 'dotenv/config';
import supabase from '../config/supabase.js';

export async function getAllCurrentInactivity(currentDate) {
    const { data, error } = await supabase
        .from('inactivity')
        .select('name')
        .lte('start', currentDate)
        .or(`end.gte.${currentDate},end.is.null`)

    if (error) {
        throw new Error(error.message);
    }

    data.map((entry) => {
        entry = entry.name;
    })

    return data;

}

export async function getInactivityByName(name) {
    const { data, error } = await supabase
        .from('inactivity')
        .select('name, start, end')
        .eq('name', name.toUpperCase())

    if (error) {
        throw new Error(error.message);
    }

    data.map((entry) => {
        if (entry.end === null) {
            entry.end = "ongoing";
        }
        return entry;
    })

    return data;
}
