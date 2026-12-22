import 'dotenv/config';
import supabase from '../config/supabase.js';

export async function getAllCurrentInactivity() {

    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');

    const currentDate = `${yyyy}-${mm}-${dd}`;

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
